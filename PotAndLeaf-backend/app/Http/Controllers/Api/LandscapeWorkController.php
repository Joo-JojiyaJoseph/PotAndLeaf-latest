<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\LandscapeCommission;
use App\Models\LandscapeEstimate;
use App\Models\LandscapePayment;
use App\Models\LandscapePlantMovement;
use App\Models\LandscapeProject;
use App\Models\LandscapeWorkEntry;
use App\Models\User;
use App\Services\WhatsApp\WhatsAppService;
use App\Support\Api\ApiResponse;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * The life of a landscaping job: estimate → send to client → approve →
 * work order → daily labour & expenses → complete → consolidated report and staff commission.
 */
class LandscapeWorkController extends Controller
{
    use ApiResponse;

    private const EXPENSE_CATEGORIES = ['plants' => 'Plants', 'material' => 'Material', 'transport' => 'Transport', 'other' => 'Other'];

    public function show(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        $this->own($request, $landscapeProject);

        return $this->ok($this->payload($request, $landscapeProject));
    }

    /** Products to pick in an estimate (plants, pots, soil, manure…). */
    public function products(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        $companyId = $request->attributes->get('company')->id;
        // Stock of every plant at each branch, so the issue form can show what is at the branch chosen.
        $perBranch = [];
        foreach (app(\App\Services\LocationStockService::class)->balances($companyId)->all() as $b) {
            $perBranch[$b['product_id']][$b['location_id']] = (float) $b['qty'];
        }
        $rows = \App\Models\Product::forCompany($companyId)->where('status', 'active')->with(['unit:id,short_name,name', 'category:id,name'])->orderBy('name')->limit(3000)
            ->get(['id', 'sku', 'name', 'retail_price', 'unit_id', 'images', 'category_id', 'length_cm', 'width_cm', 'height_cm'])
            ->map(fn ($p) => ['id' => $p->id, 'sku' => $p->sku, 'name' => $p->name, 'retail_price' => (float) $p->retail_price, 'unit' => $p->unit?->short_name ?? $p->unit?->name, 'stocks' => (object) ($perBranch[$p->id] ?? []),
                'category' => $p->category?->name,
                'size' => collect([['H', $p->height_cm], ['L', $p->length_cm], ['W', $p->width_cm]])->filter(fn ($x) => (float) $x[1] > 0)->map(fn ($x) => $x[0].' '.rtrim(rtrim(number_format((float) $x[1], 1, '.', ''), '0'), '.').' cm')->implode(' × ') ?: null,
                'image' => \App\Support\Media\MediaUrl::resolveMany($p->images ?? [])[0] ?? null]);

        return $this->ok($rows);
    }

    // ───────── Estimates ─────────

    public function storeEstimate(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $this->assertOpen($landscapeProject);
        $data = $this->validatedEstimate($request);

        $est = DB::transaction(function () use ($request, $landscapeProject, $data) {
            // One estimate per project: a second "make estimate" edits the existing one.
            $est = LandscapeEstimate::where('project_id', $landscapeProject->id)->where('status', '!=', 'superseded')->latest('id')->first();
            if ($est && $est->status === 'approved') {
                throw ValidationException::withMessages(['status' => 'This estimate is already approved and cannot be changed.']);
            }
            if ($est) {
                $est->update($this->figures($data));
            } else {
                $est = LandscapeEstimate::create($this->figures($data) + [
                    'company_id' => $landscapeProject->company_id,
                    'project_id' => $landscapeProject->id,
                    'revision'   => 1,
                    'estimate_no' => $landscapeProject->project_no,
                    'status'     => 'draft',
                    'created_by' => $request->user()->id,
                ]);
            }
            $this->saveItems($est, $data['items'] ?? []);
            $this->syncQuote($landscapeProject);

            return $est;
        });

        return $this->created($this->payload($request, $landscapeProject->fresh()), "Estimate {$est->estimate_no} saved.");
    }

    public function updateEstimate(Request $request, LandscapeEstimate $landscapeEstimate): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = $this->projectOf($request, $landscapeEstimate);
        if (! in_array($landscapeEstimate->status, ['draft', 'sent'], true)) {
            throw ValidationException::withMessages(['status' => 'An approved estimate cannot be changed.']);
        }
        $data = $this->validatedEstimate($request);
        DB::transaction(function () use ($landscapeEstimate, $project, $data) {
            $landscapeEstimate->update($this->figures($data));
            $this->saveItems($landscapeEstimate, $data['items'] ?? []);
            $this->syncQuote($project);
        });

        return $this->ok($this->payload($request, $project->fresh()), 'Estimate updated.');
    }

    public function deleteEstimate(Request $request, LandscapeEstimate $landscapeEstimate): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = $this->projectOf($request, $landscapeEstimate);
        if ($landscapeEstimate->status !== 'draft') {
            throw ValidationException::withMessages(['status' => 'Only a draft can be deleted.']);
        }
        $landscapeEstimate->delete();
        $this->syncQuote($project);

        return $this->ok($this->payload($request, $project->fresh()), 'Draft deleted.');
    }

    public function sendEstimate(Request $request, LandscapeEstimate $landscapeEstimate, WhatsAppService $whatsapp): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = $this->projectOf($request, $landscapeEstimate);
        if (in_array($landscapeEstimate->status, ['superseded', 'approved', 'rejected'], true)) {
            throw ValidationException::withMessages(['status' => $landscapeEstimate->status === 'rejected' ? 'This quotation was rejected. Make a new revision to send again.' : 'This estimate cannot be sent any more.']);
        }
        $to = $project->customer_phone;
        if (! filled($to) && filled($project->customer_id)) {
            $to = \App\Models\Customer::query()->whereKey($project->customer_id)->value('whatsapp') ?: \App\Models\Customer::query()->whereKey($project->customer_id)->value('phone');
        }
        $result = $whatsapp->sendMessage($to, $this->estimateMessage($project, $landscapeEstimate));
        if (! $result['success']) {
            return $this->message($result['message'], 422);
        }
        $landscapeEstimate->update(['status' => 'sent', 'sent_at' => now()]);
        $this->syncQuote($project);

        return $this->ok($this->payload($request, $project->fresh()), 'Estimate sent on WhatsApp.');
    }

    /** Price talks: a new revision (copy of this one) to change; the old one is kept as "superseded". */
    public function reviseEstimate(Request $request, LandscapeEstimate $landscapeEstimate): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = $this->projectOf($request, $landscapeEstimate);
        $this->assertOpen($project);
        if ($project->approved_estimate_id || in_array($landscapeEstimate->status, ['approved', 'superseded'], true)) {
            throw ValidationException::withMessages(['status' => 'Only a sent or rejected quotation can be revised.']);
        }
        DB::transaction(function () use ($request, $landscapeEstimate, $project) {
            $next = (int) LandscapeEstimate::where('project_id', $project->id)->max('revision') + 1;
            $copy = $landscapeEstimate->replicate(['sent_at', 'approved_at', 'rejected_at', 'reject_reason']);
            $copy->fill(['revision' => $next, 'status' => 'draft', 'created_by' => $request->user()->id])->save();
            foreach ($landscapeEstimate->items as $i) {
                $copy->items()->create($i->only(['kind', 'name', 'product_id', 'qty', 'unit', 'rate', 'amount', 'sort']));
            }
            $landscapeEstimate->update(['status' => 'superseded']);
            $this->syncQuote($project);
        });

        return $this->created($this->payload($request, $project->fresh()), 'New revision made. Change the prices and send it again.');
    }

    /** The customer said no to this quotation (kept for the record). */
    public function rejectEstimate(Request $request, LandscapeEstimate $landscapeEstimate): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = $this->projectOf($request, $landscapeEstimate);
        $this->assertOpen($project);
        if (! in_array($landscapeEstimate->status, ['draft', 'sent'], true)) {
            throw ValidationException::withMessages(['status' => 'Only a draft or sent quotation can be marked rejected.']);
        }
        $data = $request->validate(['reason' => ['nullable', 'string', 'max:255']]);
        $landscapeEstimate->update(['status' => 'rejected', 'rejected_at' => now(), 'reject_reason' => $data['reason'] ?? null]);
        $this->syncQuote($project);

        return $this->ok($this->payload($request, $project->fresh()), 'Quotation marked rejected. You can revise it or cancel the project.');
    }

    /** 2D / 3D plan pictures or PDFs for the enquiry. */
    public function addPlanFile(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $request->validate(['file' => ['required', 'file', 'mimes:jpg,jpeg,png,webp,pdf', 'max:10240']]);
        $file = $request->file('file');
        $files = $landscapeProject->plan_files ?? [];
        if (count($files) >= 20) {
            throw ValidationException::withMessages(['file' => 'Up to 20 plan files per project.']);
        }
        try {
            $path = $file->store('uploads/landscape/'.$landscapeProject->id, 'public');
        } catch (\Throwable $e) {
            report($e);
            throw ValidationException::withMessages(['file' => 'The server could not save the file ('.\Illuminate\Support\Str::limit($e->getMessage(), 120).'). Check that the storage folder is writable.']);
        }
        if (! $path) {
            throw ValidationException::withMessages(['file' => 'The server could not save the file. Check that the storage folder is writable.']);
        }
        $files[] = ['path' => $path, 'url' => \App\Support\Media\MediaUrl::resolve($path), 'name' => $file->getClientOriginalName()];
        $landscapeProject->update(['plan_files' => $files]);

        return $this->created($this->payload($request, $landscapeProject->fresh()), 'Plan file added.');
    }

    public function removePlanFile(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $path = (string) $request->input('path');
        $files = collect($landscapeProject->plan_files ?? []);
        abort_unless($files->contains('path', $path), 404);
        \App\Support\Media\MediaStorage::deleteIfOwned($path);
        $landscapeProject->update(['plan_files' => $files->reject(fn ($f) => $f['path'] === $path)->values()->all()]);

        return $this->ok($this->payload($request, $landscapeProject->fresh()), 'Plan file removed.');
    }

    public function approveEstimate(Request $request, LandscapeEstimate $landscapeEstimate): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = $this->projectOf($request, $landscapeEstimate);
        $this->assertOpen($project);
        if ($landscapeEstimate->status === 'superseded') {
            throw ValidationException::withMessages(['status' => 'An older revision cannot be approved.']);
        }
        if ($project->approved_estimate_id) {
            throw ValidationException::withMessages(['status' => 'An estimate is already approved. The work order has been made.']);
        }
        DB::transaction(function () use ($landscapeEstimate, $project) {
            $landscapeEstimate->update(['status' => 'approved', 'approved_at' => now()]);
            LandscapeEstimate::where('project_id', $project->id)->whereKeyNot($landscapeEstimate->id)->whereIn('status', ['draft', 'sent'])->update(['status' => 'superseded']);
            $project->update([
                'status'               => 'approved',
                'approved_estimate_id' => $landscapeEstimate->id,
                'approved_at'          => now(),
                'quoted_amount'        => $landscapeEstimate->total,
                'work_order_no'        => 'WO-'.preg_replace('/\D+/', '', $project->project_no),
                'work_order_date'      => now()->toDateString(),
                'work_order_terms'     => $project->work_order_terms ?: self::DEFAULT_TERMS,
            ]);
        });

        return $this->ok($this->payload($request, $project->fresh()), 'Estimate approved — work order made.');
    }

    // ───────── Work order, start, complete ─────────

    public function updateWorkOrder(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        abort_unless($landscapeProject->approved_estimate_id, 422, 'Approve an estimate first.');
        $data = $request->validate([
            'work_order_terms' => ['nullable', 'string', 'max:5000'],
            'advance_received' => ['nullable', 'numeric', 'min:0'],
            'start_date'       => ['nullable', 'date'],
            'end_date'         => ['nullable', 'date', 'after_or_equal:start_date'],
        ]);
        $landscapeProject->update(array_filter([
            'work_order_terms' => $data['work_order_terms'] ?? null,
            'advance_received' => isset($data['advance_received']) ? (float) $data['advance_received'] : null,
            'start_date'       => $data['start_date'] ?? null,
            'end_date'         => $data['end_date'] ?? null,
        ], fn ($v) => $v !== null));

        return $this->ok($this->payload($request, $landscapeProject->fresh()), 'Work order saved.');
    }

    public function start(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        if ($landscapeProject->status !== 'approved') {
            throw ValidationException::withMessages(['status' => 'Only an approved project can be started.']);
        }
        if (! $landscapeProject->signed_at) {
            throw ValidationException::withMessages(['status' => 'Tick "Customer signed the work order" first. The work starts after the customer signs the paper copy.']);
        }
        $landscapeProject->update(['status' => 'in_progress', 'start_date' => $landscapeProject->start_date ?: now()->toDateString()]);

        return $this->ok($this->payload($request, $landscapeProject->fresh()), 'Work started. Add each day’s labour and expenses.');
    }

    public function complete(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        if ($landscapeProject->status !== 'in_progress') {
            throw ValidationException::withMessages(['status' => 'Only a project in progress can be completed.']);
        }
        $data = $request->validate([
            'completion_note' => ['nullable', 'string', 'max:2000'],
            'completion_details' => ['nullable', 'array'],
            'completion_details.done_on' => ['nullable', 'date'],
            'completion_details.handed_to' => ['nullable', 'string', 'max:120'],
            'completion_details.remarks' => ['nullable', 'string', 'max:1000'],
            'completion_details.final_area_sqft' => ['nullable', 'numeric', 'min:0'],
        ]);
        $extras = app(LandscapeExtrasController::class)->finalBillData($request);
        if ($extras) {
            $landscapeProject->update($extras);
            $landscapeProject->refresh();
        }
        $landscapeProject->update(['status' => 'completed', 'completed_at' => now(), 'end_date' => now()->toDateString(), 'completion_note' => $data['completion_note'] ?? null,
            'completion_details' => collect($data['completion_details'] ?? [])->filter(fn ($v) => filled($v))->all() ?: null]);
        $sent = $this->notifyCompleted($landscapeProject->fresh());

        return $this->ok($this->payload($request, $landscapeProject->fresh()), 'Work completed. The report is ready.'.($sent ? ' '.$sent : ''));
    }

    /**
     * On completion: the final bill goes to the CUSTOMER's WhatsApp, and the profit statement goes only to the
     * owner / manager numbers saved in Settings (never to the customer). A WhatsApp failure never blocks the work.
     */
    private function notifyCompleted(LandscapeProject $p): string
    {
        $settings = app(\App\Services\SettingsService::class);
        if ($settings->get($p->company_id, 'whatsapp_enabled') !== '1') {
            return '';
        }
        $wa = app(\App\Services\WhatsApp\WhatsAppService::class);
        $company = \App\Models\Company::query()->whereKey($p->company_id)->value('name');
        $report = $this->report($p);
        $m = fn ($n) => '₹'.number_format((float) $n, 2);
        $log = function (string $type, string $phone, string $text, array $res) use ($p) {
            \App\Models\WhatsAppMessageLog::create([
                'company_id' => $p->company_id, 'recipient_type' => $type === 'landscape_bill' ? 'customer' : 'management', 'recipient_id' => (string) $p->id,
                'recipient_phone' => $phone, 'message_type' => $type, 'message' => $text, 'status' => $res['success'] ? 'sent' : 'failed',
                'error' => $res['success'] ? null : ($res['message'] ?? 'Send failed'), 'business_date' => now()->toDateString(), 'sent_at' => $res['success'] ? now() : null,
            ]);
        };
        $notes = [];

        // 1) Final bill to the customer.
        if ($settings->get($p->company_id, 'landscape_whatsapp_on_complete') === '1') {
            $to = $p->customer_phone;
            if (! filled($to) && filled($p->customer_id)) {
                $to = \App\Models\Customer::query()->whereKey($p->customer_id)->value('whatsapp') ?: \App\Models\Customer::query()->whereKey($p->customer_id)->value('phone');
            }
            if (filled($to)) {
                $lines = ["*Work completed — {$p->project_no}*", $company, "Work: {$p->title}", ''];
                $lines[] = 'Work value: '.$m($report['estimate_subtotal'] ?? 0);
                if (($report['estimate_gst'] ?? 0) > 0) {
                    $lines[] = 'GST: '.$m($report['estimate_gst']);
                }
                if (($report['estimate_discount'] ?? 0) > 0) {
                    $lines[] = 'Discount: −'.$m($report['estimate_discount']);
                }
                if (($report['changes_total'] ?? 0) != 0) {
                    $lines[] = 'Changes during the work: '.(($report['changes_total'] ?? 0) > 0 ? '+' : '−').$m(abs($report['changes_total']));
                }
                if (($report['extra_amount'] ?? 0) > 0) {
                    $lines[] = 'Extra amount'.(filled($p->extra_note) ? " ({$p->extra_note})" : '').': +'.$m($report['extra_amount']);
                }
                if (($report['final_discount'] ?? 0) > 0) {
                    $lines[] = 'Discount: −'.$m($report['final_discount']);
                }
                if (($report['returns_value'] ?? 0) > 0) {
                    $lines[] = 'Plants returned: −'.$m($report['returns_value']);
                }
                $lines[] = '*Total: '.$m($report['contract_value']).'*';
                $lines[] = 'Advance received: '.$m($report['advance_received']);
                $lines[] = '*Balance to pay: '.$m($report['balance_due']).'*';
                $lines[] = '';
                $lines[] = 'Thank you for choosing us.';
                $text = implode("\n", $lines);
                $res = $wa->sendMessage($to, $text);
                $log('landscape_bill', (string) $to, $text, $res);
                $notes[] = $res['success'] ? 'Final bill sent to the customer on WhatsApp.' : 'Final bill could not be sent: '.($res['message'] ?? 'error');
            } else {
                $notes[] = 'No customer phone saved, so the bill was not sent on WhatsApp.';
            }
        }

        // 2) Work completion details, then the profit statement, to the GM / MD numbers saved in Settings.
        $phones = collect(preg_split('/[,;\s]+/', (string) $settings->get($p->company_id, 'landscape_report_whatsapp_phones')))->filter(fn ($x) => strlen(preg_replace('/\D/', '', (string) $x)) >= 10)->unique()->values();
        if ($phones->isNotEmpty()) {
            $det = $p->completion_details ?? [];
            $received = (float) \App\Models\LandscapePayment::query()->where('project_id', $p->id)->where('status', 'received')->sum('amount');
            $area = $this->currentArea($p);
            $info = ["*Work completed — {$p->project_no}*", $company, "Work: {$p->title}".($p->customer_name ? " ({$p->customer_name})" : ''), ''];
            if ($p->site_address) {
                $info[] = 'Site: '.$p->site_address;
            }
            $info[] = 'Branch: '.($p->location?->name ?? '—');
            if ($area) {
                $info[] = 'Area: '.number_format($area, 2).' sq ft';
            }
            $info[] = 'Completed on: '.($det['done_on'] ?? now()->toDateString());
            $info[] = "Work days: {$report['work_days']}";
            if (filled($p->completion_note)) {
                $info[] = 'Work done: '.$p->completion_note;
            }
            if (filled($det['final_area_sqft'] ?? null)) {
                $info[] = 'Final measured area: '.number_format((float) $det['final_area_sqft'], 2).' sq ft';
            }
            if (filled($det['handed_to'] ?? null)) {
                $info[] = 'Handed over to: '.$det['handed_to'];
            }
            if (filled($det['remarks'] ?? null)) {
                $info[] = 'Remarks: '.$det['remarks'];
            }
            $info[] = 'Final bill: '.$m($report['contract_value'] ?? 0);
            $info[] = 'Received from the customer: '.$m($received);
            $info[] = '*Balance to collect: '.$m(max(0, (float) ($report['contract_value'] ?? 0) - $received)).'*';
            $infoText = implode("\n", $info);
            $okInfo = 0;
            foreach ($phones as $ph) {
                $res = $wa->sendMessage($ph, $infoText);
                $log('landscape_completion', $ph, $infoText, $res);
                $okInfo += $res['success'] ? 1 : 0;
            }
            $notes[] = "Completion details sent to {$okInfo} of {$phones->count()} management number(s).";

            $lines = ["*Landscape profit statement — {$p->project_no}*", $company, "Work: {$p->title}".($p->customer_name ? " ({$p->customer_name})" : ''), ''];
            $lines[] = 'Income (without GST): '.$m($report['net_revenue']);
            $lines[] = 'Labour: '.$m($report['labour']);
            foreach ($report['expense_by_category'] as $cat => $amt) {
                $lines[] = ucfirst((string) $cat).': '.$m($amt);
            }
            $lines[] = '*Total cost: '.$m($report['actual_cost']).'*';
            $lines[] = '*Profit: '.$m($report['profit']).($report['margin_percent'] !== null ? " ({$report['margin_percent']}%)" : '').'*';
            if (($report['commission'] ?? 0) > 0) {
                $lines[] = 'Staff commission: '.$m($report['commission']);
                $lines[] = 'Profit after commission: '.$m($report['profit_after_commission']);
            }
            $lines[] = "Work days: {$report['work_days']}";
            $text = implode("\n", $lines);
            $ok = 0;
            foreach ($phones as $ph) {
                $res = $wa->sendMessage($ph, $text);
                $log('landscape_profit', $ph, $text, $res);
                $ok += $res['success'] ? 1 : 0;
            }
            $notes[] = "Profit statement sent to {$ok} of {$phones->count()} management number(s).";
        }
        if ($notes) {
            $p->update(['report_sent_at' => now()]);
        }

        return implode(' ', $notes);
    }

    // ───────── Daily labour and expenses ─────────

    public function storeEntry(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $this->assertWorking($landscapeProject);
        $data = $this->validatedEntry($request);
        LandscapeWorkEntry::create($data + ['company_id' => $landscapeProject->company_id, 'project_id' => $landscapeProject->id, 'created_by' => $request->user()->id]);

        return $this->created($this->payload($request, $landscapeProject->fresh()), 'Entry added.');
    }

    public function updateEntry(Request $request, LandscapeWorkEntry $landscapeWorkEntry): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = LandscapeProject::findOrFail($landscapeWorkEntry->project_id);
        $this->own($request, $project);
        $this->assertWorking($project);
        $this->assertNotFromPlants($landscapeWorkEntry);
        $landscapeWorkEntry->update($this->validatedEntry($request));

        return $this->ok($this->payload($request, $project->fresh()), 'Entry updated.');
    }

    public function deleteEntry(Request $request, LandscapeWorkEntry $landscapeWorkEntry): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = LandscapeProject::findOrFail($landscapeWorkEntry->project_id);
        $this->own($request, $project);
        $this->assertWorking($project);
        $this->assertNotFromPlants($landscapeWorkEntry);
        $landscapeWorkEntry->delete();

        return $this->ok($this->payload($request, $project->fresh()), 'Entry removed.');
    }

    // ───────── Commission ─────────

    public function storeCommission(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.finance');
        $this->own($request, $landscapeProject);
        LandscapeCommission::create($this->validatedCommission($request, $landscapeProject) + ['company_id' => $landscapeProject->company_id, 'project_id' => $landscapeProject->id]);

        return $this->created($this->payload($request, $landscapeProject->fresh()), 'Commission added.');
    }

    public function updateCommission(Request $request, LandscapeCommission $landscapeCommission): JsonResponse
    {
        $this->allow($request, 'landscape.finance');
        $project = LandscapeProject::findOrFail($landscapeCommission->project_id);
        $this->own($request, $project);
        if ($landscapeCommission->status === 'paid') {
            throw ValidationException::withMessages(['status' => 'A paid commission cannot be changed.']);
        }
        $landscapeCommission->update($this->validatedCommission($request, $project));

        return $this->ok($this->payload($request, $project->fresh()), 'Commission updated.');
    }

    public function deleteCommission(Request $request, LandscapeCommission $landscapeCommission): JsonResponse
    {
        $this->allow($request, 'landscape.finance');
        $project = LandscapeProject::findOrFail($landscapeCommission->project_id);
        $this->own($request, $project);
        if ($landscapeCommission->status === 'paid') {
            throw ValidationException::withMessages(['status' => 'A paid commission cannot be removed.']);
        }
        $landscapeCommission->delete();

        return $this->ok($this->payload($request, $project->fresh()), 'Commission removed.');
    }

    /** Freezes the amount as worked out now and marks it paid. Record the cash/bank payment in Expenses. */
    public function payCommission(Request $request, LandscapeCommission $landscapeCommission): JsonResponse
    {
        $this->allow($request, 'landscape.finance');
        $project = LandscapeProject::findOrFail($landscapeCommission->project_id);
        $this->own($request, $project);
        if ($project->status !== 'completed') {
            throw ValidationException::withMessages(['status' => 'Commission is paid after the work is completed.']);
        }
        if ($landscapeCommission->status === 'paid') {
            throw ValidationException::withMessages(['status' => 'Already paid.']);
        }
        $report = $this->report($project);
        $amount = $this->commissionAmount($landscapeCommission, $report);
        $landscapeCommission->update(['amount' => $amount, 'status' => 'paid', 'paid_at' => now()]);

        return $this->ok($this->payload($request, $project->fresh()), 'Marked paid. Record the payment in Expenses.');
    }

    // ───────── Internals ─────────

    /** General conditions printed on every quotation unless the sales person writes their own. */
    public const QUOTATION_TERMS = "1. This quotation is valid for the period shown; rates may change after that.\n2. The price covers only the work, plants and materials listed here. Anything extra is quoted and agreed before it is done.\n3. An advance is taken to start the work and is adjusted against the final bill; the balance is paid on completion.\n4. The client gives access to the site, water and electricity during the work.\n5. Plants are guaranteed only with proper watering and care as advised. Damage by weather, pests or neglect after handing over is not covered.\n6. Any change in area, design or plants after approval is charged extra.\n7. GST is charged as shown. Delay caused by weather or site conditions is not counted against the schedule.";

    private const DEFAULT_TERMS = "1. The work is done as per the approved estimate and the scope in this work order.\n2. Any change in scope, area or plants will be charged extra and agreed before it is done.\n3. The advance is adjusted against the final bill; the balance is paid on completion.\n4. Plants are guaranteed only with proper watering and care as advised. Damage by weather, pests or neglect after handing over is not covered.\n5. The client gives access to the site, water and electricity during the work.\n6. Signing below confirms the client has read and accepted this work order.";

    /** @return array<string, mixed> */
    private function payload(Request $request, LandscapeProject $p): array
    {
        $companyId = $p->company_id;
        $p->load(['location:id,name', 'estimates.items', 'entries']);
        $finance = $request->user()->hasPermission('landscape.finance', $companyId);
        $company = \App\Models\Company::find($companyId) ?? $request->attributes->get('company');
        $out = [
            'project'  => $this->projectRow($p),
            'company'  => ['name' => $company?->name, 'legal_name' => $company?->legal_name, 'address' => $company?->address, 'phone' => $company?->phone, 'gst_number' => $company?->gst_number, 'email' => $company?->email],
            'estimates' => $p->estimates->map(fn ($e) => $this->estimateRow($e))->reverse()->values(),
            'entries'  => $p->entries->map(fn ($e) => $this->entryRow($e))->values(),
            'products' => \App\Models\Product::query()->forCompany($companyId)->where('status', 'active')->with('unit:id,short_name,name')->orderBy('name')->get(['id', 'sku', 'name', 'retail_price', 'cost_price', 'current_stock', 'unit_id', 'images'])
                ->map(fn ($x) => ['id' => $x->id, 'name' => $x->name, 'sku' => $x->sku, 'unit' => $x->unit?->short_name ?: $x->unit?->name, 'rate' => (float) $x->retail_price, 'stock' => (float) $x->current_stock, 'image' => \App\Support\Media\MediaUrl::resolveMany($x->images ?? [])[0] ?? null])->values(),
            'expense_categories' => collect(self::EXPENSE_CATEGORIES)->map(fn ($l, $k) => ['value' => $k, 'label' => $l])->values(),
            'changes'  => $p->changes()->orderByDesc('created_at')->orderByDesc('id')->get()->map(fn ($c) => $this->changeRow($c))->values(),
            'day_notes' => $this->dayNotes($p),
            'payments' => LandscapePayment::where('project_id', $p->id)->orderByDesc('paid_on')->orderByDesc('created_at')->get()->map(fn ($x) => ['id' => $x->id, 'amount' => (float) $x->amount, 'mode' => $x->mode, 'paid_on' => $x->paid_on->toDateString(), 'note' => $x->note, 'status' => $x->status])->values(),
            'movements' => LandscapePlantMovement::where('project_id', $p->id)->orderByDesc('moved_on')->orderByDesc('created_at')->get()->map(fn ($x) => $this->movementRow($x))->values(),
            'petty_cash' => \App\Models\LandscapePettyCash::where('company_id', $companyId)->where('project_id', $p->id)->orderByDesc('given_on')->get()->map(fn ($x) => app(LandscapeExtrasController::class)->pettyRow($x))->values(),
            'branches' => \App\Models\Location::forCompany($companyId)->where('is_active', true)->orderBy('name')->get(['id', 'name'])->map(fn ($l) => ['id' => $l->id, 'name' => $l->name])->values(),
            'plant_check' => $this->plantCheck($p)['rows'],
            'can'      => ['manage' => $request->user()->hasPermission('landscape.manage', $companyId), 'finance' => $finance, 'approve_return' => $request->user()->hasPermission('landscape.approve_return', $companyId)],
            'staff'    => User::query()->companyMembers($companyId, 'active')->orderBy('name')->get()->map(fn ($u) => ['id' => $u->id, 'name' => $u->name])->values(),
        ];
        $report = $this->report($p);
        // Everyone sees the day-wise work; only finance sees cost, profit and commission.
        $out['report'] = $finance ? $report : array_intersect_key($report, array_flip(['contract_value', 'advance_received', 'balance_due', 'days']));
        if ($finance) {
            $out['commissions'] = $p->commissions()->get()->map(fn ($c) => $this->commissionRow($c, $report))->values();
        }

        return $out;
    }

    /** @return array<string, mixed> */
    public function report(LandscapeProject $p): array
    {
        $approved = $p->approved_estimate_id ? LandscapeEstimate::find($p->approved_estimate_id) : null;
        $entries = $p->entries()->get();
        $labour = (float) $entries->where('type', 'labour')->sum('amount');
        $expense = (float) $entries->where('type', 'expense')->sum('amount');
        $byCategory = $entries->where('type', 'expense')->groupBy(fn ($e) => $e->category ?: 'other')->map(fn ($g) => round((float) $g->sum('amount'), 2));

        $original = $approved ? (float) $approved->total : 0.0;
        $changesTotal = round((float) $p->changes()->sum('price_effect'), 2);
        $returnsValue = $this->plantCheck($p)['returns_value'];
        $paymentsTotal = round((float) LandscapePayment::where('project_id', $p->id)->where('status', 'received')->sum('amount'), 2);
        $extra = (float) $p->extra_amount;
        $finalDiscount = (float) $p->final_discount;
        // What the customer is billed: the approved estimate, every change made during the work, the extra amount,
        // less the final discount and the plants taken back.
        $value = $approved ? max(0.0, round($original + $changesTotal + $extra - $finalDiscount - $returnsValue, 2)) : 0.0;
        $before = $approved ? (float) $approved->subtotal + (float) $approved->gst_amount : 0.0;
        // GST collected is not income. The discount is on the total, so it reduces the GST share in proportion.
        $gst = ($approved && $before > 0) ? round((float) $approved->gst_amount * $value / $before, 2) : 0.0;
        $net = round($value - $gst, 2);
        $cost = round($labour + $expense, 2);
        $profit = round($net - $cost, 2);

        $days = $entries->groupBy(fn ($e) => $e->work_date->toDateString())->sortKeys()->map(function ($g, $date) {
            return ['date' => $date, 'labour' => round((float) $g->where('type', 'labour')->sum('amount'), 2), 'expense' => round((float) $g->where('type', 'expense')->sum('amount'), 2), 'total' => round((float) $g->sum('amount'), 2)];
        })->values();
        $run = 0.0;
        $days = $days->map(function ($d) use (&$run) {
            $run = round($run + $d['total'], 2);

            return $d + ['running' => $run];
        })->values();

        $paid = (float) $p->commissions()->where('status', 'paid')->sum('amount');
        $pending = 0.0;
        $base = ['profit' => $profit, 'value' => $net];
        foreach ($p->commissions()->where('status', 'pending')->get() as $c) {
            $pending += $this->commissionAmount($c, $base);
        }
        $commissionTotal = round($paid + $pending, 2);

        return [
            'estimate_total' => $original, 'original_value' => $original, 'changes_total' => $changesTotal, 'extra_amount' => $extra, 'final_discount' => $finalDiscount, 'returns_value' => $returnsValue, 'payments_total' => $paymentsTotal,
            'estimate_subtotal' => $approved ? (float) $approved->subtotal : 0.0, 'estimate_gst' => $gst, 'estimate_discount' => $approved ? (float) $approved->discount : 0.0,
            'contract_value' => $value, 'net_revenue' => $net, 'advance_received' => round((float) $p->advance_received + $paymentsTotal, 2), 'balance_due' => round($value - (float) $p->advance_received - $paymentsTotal, 2),
            'labour' => round($labour, 2), 'expenses' => round($expense, 2), 'expense_by_category' => $byCategory, 'actual_cost' => $cost,
            'profit' => $profit, 'margin_percent' => $net > 0 ? round($profit / $net * 100, 1) : null,
            'commission' => $commissionTotal, 'profit_after_commission' => round($profit - $commissionTotal, 2),
            'days' => $days, 'work_days' => $days->count(),
        ];
    }

    /** Quoted against actually taken, plant by plant. */
    private function plantCheck(LandscapeProject $p): array
    {
        $approved = $p->approved_estimate_id ? LandscapeEstimate::with('items')->find($p->approved_estimate_id) : null;
        // Plants, plus any other line that is a stock product.
        $lines = ($approved?->items ?? collect())->filter(fn ($i) => $i->kind === 'plant' || $i->product_id !== null)
            ->map(fn ($i) => ['product_id' => $i->product_id, 'name' => $i->name, 'qty' => $i->qty]);
        $changes = $p->changes()->where('kind', 'plant')->orderBy('created_at')->orderBy('id')->get()
            ->map(fn ($c) => ['name' => $c->item_name, 'qty' => $c->new_number]);
        $moves = LandscapePlantMovement::where('project_id', $p->id)->orderBy('created_at')->get()
            ->map(fn ($m) => ['type' => $m->type, 'status' => $m->status, 'product_id' => $m->product_id, 'name' => $m->product_name, 'qty' => $m->qty, 'amount' => $m->amount]);

        return \App\Support\Landscape\PlantReconciliation::build($lines, $changes, $moves);
    }

    /** @param array<string, mixed> $r report or ['profit'=>…, 'value'=>…] */
    private function commissionAmount(LandscapeCommission $c, array $r): float
    {
        if ($c->status === 'paid' || $c->basis === 'fixed') {
            return round((float) $c->amount, 2);
        }
        $base = $c->basis === 'value' ? (float) ($r['value'] ?? $r['net_revenue'] ?? 0) : (float) ($r['profit'] ?? 0);

        return round(max(0.0, $base) * (float) $c->percent / 100, 2);
    }

    /** @return array<string, mixed> */
    private function validatedEstimate(Request $request): array
    {
        $data = $request->validate([
            'area_sqft'      => ['nullable', 'numeric', 'min:0'],
            'rate_per_sqft'  => ['nullable', 'numeric', 'min:0'],
            'planting_cost'  => ['nullable', 'numeric', 'min:0'],
            'service_charge' => ['nullable', 'numeric', 'min:0'],
            'other_charge'   => ['nullable', 'numeric', 'min:0'],
            'extra_charges'  => ['nullable', 'array', 'max:30'],
            'extra_charges.*.label'  => ['nullable', 'string', 'max:120'],
            'extra_charges.*.amount' => ['nullable', 'numeric', 'min:0', 'max:99999999'],
            'gst_percent'    => ['nullable', 'numeric', 'min:0', 'max:50'],
            'discount'       => ['nullable', 'numeric', 'min:0'],
            'valid_until'    => ['nullable', 'date'],
            'notes'          => ['nullable', 'string', 'max:3000'],
            'terms'          => ['nullable', 'string', 'max:5000'],
            'items'          => ['nullable', 'array', 'max:200'],
            'items.*.kind'   => ['required', Rule::in(['plant', 'material', 'other'])],
            'items.*.name'   => ['required', 'string', 'max:160'],
            'items.*.product_id' => ['nullable', 'uuid'],
            'items.*.qty'    => ['required', 'numeric', 'min:0'],
            'items.*.unit'   => ['nullable', 'string', 'max:20'],
            'items.*.rate'   => ['required', 'numeric', 'min:0'],
        ], ['items.*.name.required' => 'Every line needs a name.']);

        $fig = $this->figures($data);
        if ((float) ($data['discount'] ?? 0) > $fig['subtotal'] + $fig['gst_amount'] + 0.005) {
            throw ValidationException::withMessages(['discount' => 'The discount cannot be more than the estimate total.']);
        }

        return $data;
    }

    /**
     * Sums: work charge (area × rate) + plants/material lines + planting cost + service charge + other,
     * then GST, then the discount comes off that total.
     *
     * @param  array<string, mixed>  $d
     * @return array<string, mixed>
     */
    private function figures(array $d): array
    {
        $lines = 0.0;
        foreach ($d['items'] ?? [] as $i) {
            $lines += round((float) $i['qty'] * (float) $i['rate'], 2);
        }
        $work = round((float) ($d['area_sqft'] ?? 0) * (float) ($d['rate_per_sqft'] ?? 0), 2);
        // Named extra expenses (site visit, transport, permit…) add up into the "other charge".
        $extras = collect($d['extra_charges'] ?? [])->filter(fn ($x) => (float) ($x['amount'] ?? 0) > 0)
            ->map(fn ($x) => ['label' => trim((string) ($x['label'] ?? '')) ?: 'Extra expense', 'amount' => round((float) $x['amount'], 2)])->values()->all();
        if (array_key_exists('extra_charges', $d)) {
            $d['other_charge'] = round(array_sum(array_column($extras, 'amount')), 2);
        }
        $subtotal = round($work + $lines + (float) ($d['planting_cost'] ?? 0) + (float) ($d['service_charge'] ?? 0) + (float) ($d['other_charge'] ?? 0), 2);
        $gst = round($subtotal * (float) ($d['gst_percent'] ?? 0) / 100, 2);
        $discount = round(min((float) ($d['discount'] ?? 0), $subtotal + $gst), 2);

        return [
            'area_sqft' => (float) ($d['area_sqft'] ?? 0), 'rate_per_sqft' => (float) ($d['rate_per_sqft'] ?? 0),
            'planting_cost' => (float) ($d['planting_cost'] ?? 0), 'service_charge' => (float) ($d['service_charge'] ?? 0), 'other_charge' => (float) ($d['other_charge'] ?? 0), 'extra_charges' => $extras,
            'gst_percent' => (float) ($d['gst_percent'] ?? 0), 'subtotal' => $subtotal, 'gst_amount' => $gst, 'discount' => $discount,
            'total' => round($subtotal + $gst - $discount, 2),
            'valid_until' => $d['valid_until'] ?? null, 'notes' => $d['notes'] ?? null, 'terms' => filled($d['terms'] ?? null) ? $d['terms'] : self::QUOTATION_TERMS,
        ];
    }

    /** @param array<int, array<string, mixed>> $items */
    private function saveItems(LandscapeEstimate $est, array $items): void
    {
        $est->items()->delete();
        foreach (array_values($items) as $n => $i) {
            $est->items()->create([
                'kind' => $i['kind'], 'name' => $i['name'], 'product_id' => $i['product_id'] ?? null, 'qty' => (float) $i['qty'],
                'unit' => $i['unit'] ?? null, 'rate' => (float) $i['rate'], 'amount' => round((float) $i['qty'] * (float) $i['rate'], 2), 'sort' => $n,
            ]);
        }
    }

    /** The project shows the amount of its live (latest not-superseded) estimate. */
    private function syncQuote(LandscapeProject $p): void
    {
        if ($p->approved_estimate_id) {
            return;
        }
        $live = LandscapeEstimate::where('project_id', $p->id)->where('status', '!=', 'superseded')->orderByDesc('revision')->first();
        $status = $p->status;
        if ($live && $live->status === 'sent' && $status === 'enquiry') {
            $status = 'quoted';
        } elseif (! $live && $status === 'quoted') {
            $status = 'enquiry';
        }
        $p->update(['quoted_amount' => $live ? $live->total : 0, 'status' => $status]);
    }

    private function estimateMessage(LandscapeProject $p, LandscapeEstimate $e): string
    {
        $m = fn ($n) => '₹'.number_format((float) $n, 2);
        $e->loadMissing('items');
        $company = \App\Models\Company::query()->whereKey($p->company_id)->value('name');
        $lines = ["*Estimate {$e->estimate_no}* — {$company}", "Work: {$p->title} (".(LandscapeProject::SERVICES[$p->service_type] ?? $p->service_type).')'];
        if ($p->site_address) {
            $lines[] = "Site: {$p->site_address}";
        }
        $lines[] = '';
        if ((float) $e->area_sqft > 0 && (float) $e->rate_per_sqft > 0) {
            $sqm = round((float) $e->area_sqft * LandscapeExtrasController::SQM_PER_SQFT, 2);
            $lines[] = "Area {$sqm} sq m (".(float) $e->area_sqft." sq ft) × {$m($e->rate_per_sqft)} per sq ft = {$m($e->area_sqft * $e->rate_per_sqft)}";
        }
        $plants = $e->items->where('kind', 'plant');
        if ($plants->count()) {
            $lines[] = "Plants: {$plants->sum('qty')} nos ({$plants->count()} kinds) = {$m($plants->sum('amount'))}";
        }
        foreach ($e->items->where('kind', '!=', 'plant') as $i) {
            $lines[] = "{$i->name}: {$m($i->amount)}";
        }
        foreach ([['Planting cost', $e->planting_cost], ['Service charge', $e->service_charge], ['Other', $e->other_charge]] as [$label, $v]) {
            if ((float) $v > 0) {
                $lines[] = "{$label}: {$m($v)}";
            }
        }
        if ((float) $e->gst_amount > 0) {
            $lines[] = "GST {$e->gst_percent}%: {$m($e->gst_amount)}";
        }
        if ((float) $e->discount > 0) {
            $lines[] = "Discount: −{$m($e->discount)}";
        }
        $lines[] = '';
        $lines[] = "*Total: {$m($e->total)}*";
        if ($e->valid_until) {
            $lines[] = 'Valid until '.$e->valid_until->format('d M Y');
        }
        if (filled($e->terms)) {
            $lines[] = '';
            $lines[] = '*Terms & conditions*';
            $lines[] = trim($e->terms);
        }
        $lines[] = '';
        $lines[] = 'Reply to confirm and we will prepare the work order.';

        return implode("\n", $lines);
    }

    /** @return array<string, mixed> */
    private function validatedEntry(Request $request): array
    {
        $data = $request->validate([
            'work_date' => ['required', 'date'],
            'type'      => ['required', Rule::in(['labour', 'expense'])],
            'category'  => ['nullable', Rule::in(array_keys(self::EXPENSE_CATEGORIES))],
            'name'      => ['required', 'string', 'max:160'],
            'qty'       => ['nullable', 'numeric', 'min:0'],
            'rate'      => ['required', 'numeric', 'min:0'],
            'notes'     => ['nullable', 'string', 'max:1000'],
        ], ['name.required' => 'Say who worked, or what the money was spent on.']);
        $qty = $data['type'] === 'labour' ? (float) ($data['qty'] ?? 1) : 1.0;

        return [
            'work_date' => $data['work_date'], 'type' => $data['type'],
            'category' => $data['type'] === 'expense' ? ($data['category'] ?? 'other') : null,
            'name' => $data['name'], 'qty' => $qty, 'rate' => (float) $data['rate'],
            'amount' => round($qty * (float) $data['rate'], 2), 'notes' => $data['notes'] ?? null,
        ];
    }

    /** @return array<string, mixed> */
    private function validatedCommission(Request $request, LandscapeProject $p): array
    {
        $data = $request->validate([
            'user_id'    => ['nullable', 'integer'],
            'staff_name' => ['nullable', 'string', 'max:120'],
            'role'       => ['required', Rule::in(['brought', 'worked', 'supervised'])],
            'basis'      => ['required', Rule::in(['profit', 'value', 'fixed'])],
            'percent'    => ['nullable', 'numeric', 'min:0', 'max:100'],
            'amount'     => ['nullable', 'numeric', 'min:0'],
            'notes'      => ['nullable', 'string', 'max:500'],
        ]);
        $name = $data['staff_name'] ?? null;
        if (filled($data['user_id'] ?? null)) {
            $u = User::query()->companyMembers($p->company_id)->whereKey($data['user_id'])->first();
            abort_unless($u, 422, 'That person does not work in this company.');
            $name = $name ?: $u->name;
        }
        if (! filled($name)) {
            throw ValidationException::withMessages(['staff_name' => 'Choose a staff member or type a name.']);
        }
        if ($data['basis'] === 'fixed' && ! (float) ($data['amount'] ?? 0)) {
            throw ValidationException::withMessages(['amount' => 'Enter the fixed amount.']);
        }
        if ($data['basis'] !== 'fixed' && ! (float) ($data['percent'] ?? 0)) {
            throw ValidationException::withMessages(['percent' => 'Enter the percentage.']);
        }

        return [
            'user_id' => $data['user_id'] ?? null, 'staff_name' => $name, 'role' => $data['role'], 'basis' => $data['basis'],
            'percent' => $data['basis'] === 'fixed' ? null : (float) $data['percent'],
            'amount' => $data['basis'] === 'fixed' ? (float) $data['amount'] : 0, 'notes' => $data['notes'] ?? null,
        ];
    }

    private function assertNotFromPlants(LandscapeWorkEntry $e): void
    {
        if (filled($e->movement_id) || filled($e->petty_spend_id)) {
            throw ValidationException::withMessages(['entry' => 'This line comes from a plant issue, a plant return or a petty-cash spend. Change it from there.']);
        }
    }

    /** What the customer is billed right now: approved estimate, changes, extra amount, discount, less plants returned. */
    public function currentValue(LandscapeProject $p): float
    {
        return (float) $this->report($p)['contract_value'];
    }

    private function assertOpen(LandscapeProject $p): void
    {
        if (in_array($p->status, ['completed', 'cancelled'], true)) {
            throw ValidationException::withMessages(['status' => 'This project is closed.']);
        }
    }

    private function assertWorking(LandscapeProject $p): void
    {
        if (! in_array($p->status, ['approved', 'in_progress'], true)) {
            throw ValidationException::withMessages(['status' => $p->status === 'completed' ? 'The work is completed. Entries can no longer be changed.' : 'Approve the estimate and start the work before adding daily entries.']);
        }
    }

    private function projectOf(Request $request, LandscapeEstimate $e): LandscapeProject
    {
        $p = LandscapeProject::findOrFail($e->project_id);
        $this->own($request, $p);

        return $p;
    }

    private function own(Request $request, LandscapeProject $p): void
    {
        abort_unless($request->user()->is_super_admin || (string) $p->company_id === (string) $request->attributes->get('company')->id, 404);
    }

    private function allow(Request $request, string $permission): void
    {
        abort_unless($request->user()->hasPermission($permission, $request->attributes->get('company')->id), 403);
    }

    /** @return array<string, mixed> */
    /** The one area figure to trust: the latest area change, else the approved quotation, else what the enquiry said. */
    public function currentArea(LandscapeProject $p): ?float
    {
        $changed = $p->changes()->where('kind', 'area')->latest('created_at')->latest('id')->value('new_number');
        $quoted = $p->approved_estimate_id ? LandscapeEstimate::query()->whereKey($p->approved_estimate_id)->value('area_sqft') : null;
        $v = $changed ?? (($quoted && (float) $quoted > 0) ? $quoted : null) ?? $p->site_area_sqft;

        return $v !== null ? round((float) $v, 2) : null;
    }

    private function projectRow(LandscapeProject $p): array
    {
        return [
            'id' => $p->id, 'project_no' => $p->project_no, 'title' => $p->title, 'location' => $p->location?->name, 'location_id' => $p->location_id,
            'customer_name' => $p->customer_name, 'customer_phone' => $p->customer_phone,
            'service_type' => $p->service_type, 'service' => LandscapeProject::SERVICES[$p->service_type] ?? $p->service_type,
            'site_address' => $p->site_address, 'site_area_sqft' => $p->site_area_sqft !== null ? (float) $p->site_area_sqft : null,
            'visit_date' => optional($p->visit_date)->toDateString(), 'start_date' => optional($p->start_date)->toDateString(), 'end_date' => optional($p->end_date)->toDateString(),
            'quoted_amount' => (float) $p->quoted_amount, 'advance_received' => (float) $p->advance_received, 'status' => $p->status, 'notes' => $p->notes,
            'work_order_no' => $p->work_order_no, 'work_order_date' => optional($p->work_order_date)->toDateString(), 'work_order_terms' => $p->work_order_terms, 'default_quotation_terms' => self::QUOTATION_TERMS,
            'current_area_sqft' => $this->currentArea($p), 'bill_lines' => array_values($p->bill_lines ?? []), 'completion_details' => $p->completion_details,
            'lead_source' => $p->lead_source, 'plan_type' => $p->plan_type ?: 'none', 'plan_type_label' => LandscapeProject::PLAN_TYPES[$p->plan_type ?: 'none'] ?? '', 'requirements' => $p->requirements, 'items_needed' => $p->items_needed, 'plan_files' => array_values($p->plan_files ?? []),
            'report_sent_at' => optional($p->report_sent_at)->toDateTimeString(),
            'signed_at' => optional($p->signed_at)->toDateTimeString(), 'extra_amount' => (float) $p->extra_amount, 'extra_note' => $p->extra_note, 'final_discount' => (float) $p->final_discount,
            'cover' => (collect($p->plan_files ?? [])->first(fn ($f) => preg_match('/\.(jpe?g|png|webp|gif)$/i', (string) ($f['name'] ?? $f['path'] ?? ''))))['url'] ?? null,
            'created_at' => optional($p->created_at)->toDateString(), 'approved_on' => optional($p->approved_at)->toDateString(),
            'approved_estimate_id' => $p->approved_estimate_id, 'completed_at' => optional($p->completed_at)->toDateString(), 'completion_note' => $p->completion_note,
        ];
    }

    /** @return array<string, mixed> */
    private function estimateRow(LandscapeEstimate $e): array
    {
        return [
            'id' => $e->id, 'revision' => $e->revision, 'estimate_no' => $e->estimate_no, 'status' => $e->status,
            'area_sqft' => (float) $e->area_sqft, 'rate_per_sqft' => (float) $e->rate_per_sqft,
            'planting_cost' => (float) $e->planting_cost, 'service_charge' => (float) $e->service_charge, 'other_charge' => (float) $e->other_charge, 'extra_charges' => array_values($e->extra_charges ?? []),
            'gst_percent' => (float) $e->gst_percent, 'subtotal' => (float) $e->subtotal, 'gst_amount' => (float) $e->gst_amount, 'discount' => (float) $e->discount, 'total' => (float) $e->total,
            'valid_until' => optional($e->valid_until)->toDateString(), 'notes' => $e->notes, 'terms' => $e->terms, 'rejected_at' => optional($e->rejected_at)->toDateString(), 'reject_reason' => $e->reject_reason, 'sent_at' => optional($e->sent_at)->toDateTimeString(), 'created_at' => optional($e->created_at)->toDateString(),
            'items' => $e->items->map(fn ($i) => ['kind' => $i->kind, 'name' => $i->name, 'product_id' => $i->product_id, 'qty' => (float) $i->qty, 'unit' => $i->unit, 'rate' => (float) $i->rate, 'amount' => (float) $i->amount])->values(),
        ];
    }

    /** @return array<string, mixed> */
    private function entryRow(LandscapeWorkEntry $e): array
    {
        return ['id' => $e->id, 'work_date' => $e->work_date->toDateString(), 'type' => $e->type, 'category' => $e->category, 'name' => $e->name, 'qty' => (float) $e->qty, 'rate' => (float) $e->rate, 'amount' => (float) $e->amount, 'notes' => $e->notes, 'from_daily' => filled($e->statement_id), 'linked' => filled($e->movement_id) || filled($e->petty_spend_id)];
    }

    /** @return array<string, mixed> */
    private function changeRow(\App\Models\LandscapeProjectChange $c): array
    {
        $who = $c->changed_by ? User::query()->whereKey($c->changed_by)->value('name') : null;

        return [
            'id' => $c->id, 'kind' => $c->kind, 'item_name' => $c->item_name, 'old_value' => $c->old_value, 'new_value' => $c->new_value,
            'old_number' => $c->old_number !== null ? (float) $c->old_number : null, 'new_number' => $c->new_number !== null ? (float) $c->new_number : null,
            'price_before' => (float) $c->price_before, 'price_effect' => (float) $c->price_effect, 'price_after' => (float) $c->price_after,
            'reason' => $c->reason, 'changed_by' => $who, 'at' => optional($c->created_at)->toDateTimeString(), 'on' => ($c->changed_on ?? $c->created_at)?->toDateString(), 'extra' => $c->extra ?? [],
        ];
    }

    /** @return array<string, mixed> */
    /** Per-day status and custom fields typed on the project's daily work. @return list<array<string, mixed>> */
    private function dayNotes(LandscapeProject $p): array
    {
        if (! $p->location_id) {
            return [];
        }

        return \App\Models\LandscapeDailyStatement::query()->where('company_id', $p->company_id)->where('location_id', $p->location_id)->orderByDesc('statement_date')->limit(400)->get()
            ->map(function ($st) use ($p) {
                $site = collect($st->sites ?? [])->firstWhere('project_id', $p->id);

                return $site && (filled($site['work_status'] ?? null) || ! empty($site['extra'])) ? ['date' => $st->statement_date->toDateString(), 'work_status' => $site['work_status'] ?? '', 'extra' => $site['extra'] ?? []] : null;
            })->filter()->values()->all();
    }

    private function movementRow(LandscapePlantMovement $m): array
    {
        return [
            'id' => $m->id, 'type' => $m->type, 'movement_no' => $m->movement_no, 'product_id' => $m->product_id, 'product_name' => $m->product_name,
            'qty' => (float) $m->qty, 'bill_rate' => (float) $m->bill_rate, 'amount' => (float) $m->amount, 'location_id' => $m->location_id,
            'branch' => $m->location_id ? \App\Models\Location::query()->whereKey($m->location_id)->value('name') : null,
            'moved_on' => $m->moved_on->toDateString(), 'status' => $m->status, 'note' => $m->note, 'reject_reason' => $m->reject_reason,
            'requested_by' => $m->requested_by ? User::query()->whereKey($m->requested_by)->value('name') : null,
            'approved_by' => $m->approved_by ? User::query()->whereKey($m->approved_by)->value('name') : null,
        ];
    }

    /** @param array<string, mixed> $report */
    private function commissionRow(LandscapeCommission $c, array $report): array
    {
        return [
            'id' => $c->id, 'user_id' => $c->user_id, 'staff_name' => $c->staff_name, 'role' => $c->role, 'basis' => $c->basis,
            'percent' => $c->percent !== null ? (float) $c->percent : null, 'status' => $c->status, 'paid_at' => optional($c->paid_at)->toDateString(), 'notes' => $c->notes,
            'amount' => $this->commissionAmount($c, ['profit' => $report['profit'], 'value' => $report['net_revenue']]),
        ];
    }
}
