<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\LandscapeEstimate;
use App\Models\LandscapePayment;
use App\Models\LandscapePettyCash;
use App\Models\LandscapePettySpend;
use App\Models\LandscapePlantMovement;
use App\Models\LandscapeProject;
use App\Models\LandscapeProjectChange;
use App\Models\LandscapeWorkEntry;
use App\Models\Location;
use App\Models\Product;
use App\Models\User;
use App\Services\AccountingEngine;
use App\Services\ChartOfAccountsService;
use App\Services\InventoryService;
use App\Services\LocationStockService;
use App\Support\Api\ApiResponse;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Landscape: customer "signed" tick, final bill extras, change history during the work, customer payments
 * (straight to the main bank account), petty cash for the landscape team, and plants issued to / returned from a project.
 */
class LandscapeExtrasController extends Controller
{
    use ApiResponse;

    public const SQM_PER_SQFT = 0.09290304;

    // ───────── Customer signed the work order ─────────

    public function sign(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        abort_unless($landscapeProject->approved_estimate_id, 422, 'Approve an estimate and make the work order first.');
        if ($landscapeProject->status !== 'approved') {
            throw ValidationException::withMessages(['status' => 'The signed tick can be changed only before the work starts.']);
        }
        $on = $request->boolean('signed', true);
        $landscapeProject->update(['signed_at' => $on ? now() : null, 'signed_by' => $on ? $request->user()->id : null]);

        return $this->respond($request, $landscapeProject, $on ? 'Marked as signed by the customer.' : 'Signed tick removed.');
    }

    // ───────── Final bill: extra amount and discount ─────────

    public function finalBill(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $this->assertWorking($landscapeProject);
        $landscapeProject->update($this->finalBillData($request));

        return $this->respond($request, $landscapeProject, 'Final bill updated.');
    }

    /** @return array<string, mixed> */
    public function finalBillData(Request $request): array
    {
        $d = $request->validate([
            'extra_amount'   => ['nullable', 'numeric', 'min:0', 'max:99999999'],
            'extra_note'     => ['nullable', 'string', 'max:200'],
            'final_discount' => ['nullable', 'numeric', 'min:0', 'max:99999999'],
            // Named lines on the final bill: kind add = charge more, less = take off.
            'bill_lines'          => ['nullable', 'array', 'max:30'],
            'bill_lines.*.kind'   => ['required_with:bill_lines', Rule::in(['add', 'less'])],
            'bill_lines.*.label'  => ['nullable', 'string', 'max:120'],
            'bill_lines.*.amount' => ['nullable', 'numeric', 'min:0', 'max:99999999'],
        ]);
        $out = [];
        if (array_key_exists('bill_lines', $d)) {
            $lines = collect($d['bill_lines'] ?? [])->filter(fn ($l) => (float) ($l['amount'] ?? 0) > 0)
                ->map(fn ($l) => ['kind' => $l['kind'], 'label' => trim((string) ($l['label'] ?? '')) ?: ($l['kind'] === 'add' ? 'Extra charge' : 'Discount'), 'amount' => round((float) $l['amount'], 2)])->values();
            $out['bill_lines'] = $lines->all();
            $d['extra_amount'] = round((float) $lines->where('kind', 'add')->sum('amount'), 2);
            $d['final_discount'] = round((float) $lines->where('kind', 'less')->sum('amount'), 2);
            $d['extra_note'] = mb_substr($lines->where('kind', 'add')->pluck('label')->implode('; '), 0, 200);
        }
        foreach (['extra_amount', 'final_discount'] as $k) {
            if (array_key_exists($k, $d)) {
                $out[$k] = round((float) $d[$k], 2);
            }
        }
        if (array_key_exists('extra_note', $d)) {
            $out['extra_note'] = $d['extra_note'];
        }

        return $out;
    }

    // ───────── Change history during the work ─────────

    public function storeChange(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $this->assertWorking($landscapeProject);
        $d = $request->validate([
            'kind'         => ['required', Rule::in(['area', 'plant', 'size', 'category', 'extra_work', 'other'])],
            'item_name'    => ['nullable', 'string', 'max:160'],
            'old_value'    => ['nullable', 'string', 'max:160'],
            'new_value'    => ['nullable', 'string', 'max:160'],
            'old_qty'      => ['nullable', 'numeric', 'min:0'],
            'new_qty'      => ['nullable', 'numeric', 'min:0'],
            'rate'         => ['nullable', 'numeric', 'min:0'],
            'new_area'     => ['nullable', 'numeric', 'min:0'],
            'old_number'   => ['nullable', 'numeric', 'min:0'],
            'new_number'   => ['nullable', 'numeric', 'min:0'],
            'area_unit'    => ['nullable', Rule::in(['sqft', 'sqm'])],
            'price_effect' => ['nullable', 'numeric', 'min:-99999999', 'max:99999999'],
            'reason'       => ['nullable', 'string', 'max:500'],
            'changed_on'   => ['nullable', 'date'],
            'extra'        => ['nullable', 'array', 'max:12'],
            'extra.*.label' => ['nullable', 'string', 'max:60'],
            'extra.*.value' => ['nullable', 'string', 'max:200'],
        ]);
        $approved = LandscapeEstimate::with('items')->find($landscapeProject->approved_estimate_id);
        $gstFactor = 1 + ((float) ($approved?->gst_percent ?? 0)) / 100;
        $row = ['kind' => $d['kind'], 'item_name' => $d['item_name'] ?? null, 'reason' => $d['reason'] ?? null, 'changed_on' => $d['changed_on'] ?? now()->toDateString(),
            'extra' => collect($d['extra'] ?? [])->filter(fn ($x) => filled($x['label'] ?? null))->map(fn ($x) => ['label' => trim($x['label']), 'value' => trim((string) ($x['value'] ?? ''))])->values()->all()];
        $effect = isset($d['price_effect']) && $d['price_effect'] !== '' ? (float) $d['price_effect'] : null;

        if ($d['kind'] === 'area') {
            if (! isset($d['new_area'])) {
                throw ValidationException::withMessages(['new_area' => 'Enter the new area.']);
            }
            $newSqft = round((float) $d['new_area'] / (($d['area_unit'] ?? 'sqft') === 'sqm' ? self::SQM_PER_SQFT : 1), 2);
            $oldSqft = (float) ($landscapeProject->changes()->where('kind', 'area')->latest('created_at')->latest('id')->value('new_number') ?? $approved?->area_sqft ?? $landscapeProject->site_area_sqft ?? 0);
            $row += ['old_number' => $oldSqft, 'new_number' => $newSqft, 'old_value' => self::areaText($oldSqft), 'new_value' => self::areaText($newSqft), 'item_name' => $row['item_name'] ?: 'Area'];
            $effect ??= round(($newSqft - $oldSqft) * (float) ($approved?->rate_per_sqft ?? 0) * $gstFactor, 2);
        } elseif ($d['kind'] === 'plant') {
            if (blank($d['item_name'] ?? null)) {
                throw ValidationException::withMessages(['item_name' => 'Say which plant changed.']);
            }
            $rate = isset($d['rate']) ? (float) $d['rate'] : (float) ($approved?->items->first(fn ($i) => strcasecmp($i->name, (string) $d['item_name']) === 0)?->rate ?? 0);
            if (isset($d['old_qty']) || isset($d['new_qty'])) {
                $o = (float) ($d['old_qty'] ?? 0);
                $n = (float) ($d['new_qty'] ?? 0);
                $row += ['old_number' => $o, 'new_number' => $n, 'old_value' => $d['old_value'] ?? rtrim(rtrim(number_format($o, 3, '.', ''), '0'), '.').' nos', 'new_value' => $d['new_value'] ?? rtrim(rtrim(number_format($n, 3, '.', ''), '0'), '.').' nos'];
                $effect ??= round(($n - $o) * $rate * $gstFactor, 2);
            } else {
                $row += ['old_value' => $d['old_value'] ?? null, 'new_value' => $d['new_value'] ?? null];
            }
        } else {
            if ($d['kind'] === 'extra_work') {
                if (blank($d['item_name'] ?? null) || $effect === null || $effect <= 0) {
                    throw ValidationException::withMessages(['item_name' => 'Say what the extra work is and its price.']);
                }
            } elseif ($d['kind'] === 'other') {
                if (blank($d['item_name'] ?? null)) {
                    throw ValidationException::withMessages(['item_name' => 'Say what changed.']);
                }
            } elseif (blank($d['new_value'] ?? null)) {
                throw ValidationException::withMessages(['new_value' => 'Enter the new '.$d['kind'].'.']);
            }
            $row += ['old_value' => $d['old_value'] ?? null, 'new_value' => $d['new_value'] ?? null];
        }
        // Numbers of the old and new value, so the next change can start from them.
        foreach (['old_number', 'new_number'] as $nk) {
            if (! array_key_exists($nk, $row) && isset($d[$nk])) {
                $row[$nk] = (float) $d[$nk];
            }
        }
        $effect = round((float) ($effect ?? 0), 2);

        DB::transaction(function () use ($request, $landscapeProject, $row, $effect) {
            $before = app(LandscapeWorkController::class)->currentValue($landscapeProject);
            LandscapeProjectChange::create($row + [
                'company_id' => $landscapeProject->company_id, 'project_id' => $landscapeProject->id,
                'price_before' => $before, 'price_effect' => $effect, 'price_after' => round($before + $effect, 2), 'changed_by' => $request->user()->id,
            ]);
        });

        return $this->respond($request, $landscapeProject, 'Change saved in the history.'.($effect != 0 ? ' Price '.($effect > 0 ? 'up' : 'down').' by ₹'.number_format(abs($effect), 2).'.' : ''), true);
    }

    private static function areaText(float $sqft): string
    {
        return rtrim(rtrim(number_format($sqft, 2, '.', ''), '0'), '.').' sq ft';
    }

    // ───────── Customer payments (credited straight to the main bank account) ─────────

    public function storePayment(Request $request, LandscapeProject $landscapeProject, AccountingEngine $books): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $this->assertOpen($landscapeProject);
        $d = $request->validate([
            'amount'  => ['required', 'numeric', 'gt:0', 'max:99999999'],
            'mode'    => ['required', Rule::in(['cash', 'upi', 'card', 'bank', 'cheque'])],
            'paid_on' => ['nullable', 'date'],
            'note'    => ['nullable', 'string', 'max:300'],
        ]);
        DB::transaction(function () use ($request, $landscapeProject, $d, $books) {
            $group = (string) \Illuminate\Support\Str::uuid();
            $paidOn = $d['paid_on'] ?? now()->toDateString();
            $label = "{$landscapeProject->project_no} {$landscapeProject->title}".($landscapeProject->customer_name ? " ({$landscapeProject->customer_name})" : '');
            $isCash = $d['mode'] === 'cash';
            $main = app(LocationStockService::class)->defaultLocation($landscapeProject->company_id);
            $v = $books->post($landscapeProject->company_id, [
                'voucher_type' => $isCash ? 'cash_receipt' : 'bank_receipt', 'voucher_date' => $paidOn, 'amount' => (float) $d['amount'],
                'counterpart_account_id' => app(ChartOfAccountsService::class)->systemAccount($landscapeProject->company_id, 'customer_advance')->id,
                'narration' => 'Landscape project '.$label.' — received directly from the customer ('.$d['mode'].')'.($isCash ? '; cash goes to the landscaping cash book' : '; credited to the main bank account').(filled($d['note'] ?? null) ? ' · '.$d['note'] : ''),
                'source_type' => 'landscape_payment', 'source_id' => $group,
            ], $request->user()->id);
            // Cash stays with the landscaping branch; bank / UPI / card / cheque go to the main account.
            $where = $isCash && $landscapeProject->location_id ? $landscapeProject->location_id : $main?->id;
            if ($where) {
                $v->forceFill(['location_id' => $where])->save();
            }
            LandscapePayment::create([
                'company_id' => $landscapeProject->company_id, 'project_id' => $landscapeProject->id, 'amount' => round((float) $d['amount'], 2), 'mode' => $d['mode'],
                'paid_on' => $paidOn, 'voucher_group' => $group, 'created_by' => $request->user()->id,
                'note' => trim(($isCash ? 'Cash credited to the landscaping account. ' : 'Credited to the main bank account. ').($d['note'] ?? '')),
            ]);
        });

        return $this->respond($request, $landscapeProject, $d['mode'] === 'cash' ? 'Cash payment saved and credited to the landscaping account.' : 'Payment saved and credited to the main bank account.', true);
    }

    public function cancelPayment(Request $request, LandscapePayment $landscapePayment, AccountingEngine $books): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $project = LandscapeProject::findOrFail($landscapePayment->project_id);
        $this->own($request, $project);
        if ($landscapePayment->status !== 'received') {
            throw ValidationException::withMessages(['status' => 'This payment is already cancelled.']);
        }
        DB::transaction(function () use ($landscapePayment, $books) {
            $landscapePayment->update(['status' => 'cancelled']);
            if ($landscapePayment->voucher_group) {
                $books->cancelBySource('landscape_payment', $landscapePayment->voucher_group);
            }
        });

        return $this->respond($request, $project, 'Payment cancelled and removed from the bank book.');
    }

    // ───────── Petty cash for the landscape team ─────────

    public function pettyCashIndex(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        $companyId = $request->attributes->get('company')->id;
        $rows = LandscapePettyCash::query()->where('company_id', $companyId)
            ->when($request->query('project_id'), fn ($q, $v) => $q->where('project_id', $v))
            ->orderByDesc('given_on')->orderByDesc('created_at')->limit(200)->get();

        $out = $rows->map(fn ($r) => $this->pettyRow($r))->values();
        $live = $out->where('status', 'given');

        return $this->ok([
            'rows' => $out, 'given_total' => round((float) $live->sum('amount'), 2),
            'spent_total' => round((float) $live->sum('spent'), 2), 'handed_back_total' => round((float) $live->sum('handed_back'), 2), 'with_staff_total' => round((float) $live->sum('balance'), 2),
            'cash_available' => round($this->cashAt($companyId, $this->pettyLocation($companyId, null)), 2),
        ]);
    }

    public function pettyCashStore(Request $request, AccountingEngine $books): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $companyId = $request->attributes->get('company')->id;
        $d = $request->validate([
            'scope'      => ['required', Rule::in(['person', 'project'])],   // a person in the project, or the project as a whole
            'user_id'    => ['nullable', 'integer'],
            'given_to'   => ['nullable', 'string', 'max:120'],
            'project_id' => ['required', 'uuid'],
            'amount'     => ['required', 'numeric', 'gt:0', 'max:99999999'],
            'given_on'   => ['nullable', 'date'],
            'note'       => ['nullable', 'string', 'max:300'],
        ]);
        $project = LandscapeProject::query()->where('company_id', $companyId)->findOrFail($d['project_id']);
        $name = $d['given_to'] ?? null;
        if ($d['scope'] === 'person') {
            if (filled($d['user_id'] ?? null)) {
                $u = User::query()->companyMembers($companyId)->whereKey($d['user_id'])->first();
                abort_unless($u, 422, 'That person does not work in this company.');
                $name = $name ?: $u->name;
            }
            if (blank($name)) {
                throw ValidationException::withMessages(['given_to' => 'Choose who gets the cash.']);
            }
        } else {
            $name = $name ?: $project->project_no.' '.$project->title;
        }
        $locationId = $this->pettyLocation($companyId, $project);
        $available = $this->cashAt($companyId, $locationId);
        if ((float) $d['amount'] > $available + 0.005) {
            $branch = $locationId ? (Location::query()->whereKey($locationId)->value('name') ?: 'this branch') : 'this branch';
            throw ValidationException::withMessages(['amount' => 'Only ₹'.number_format(max(0, $available), 2)." cash is in the {$branch} cash book. Send cash to this branch first, or give a smaller amount."]);
        }
        $row = DB::transaction(function () use ($request, $companyId, $d, $name, $project, $locationId, $books) {
            $group = (string) \Illuminate\Support\Str::uuid();
            $given = $d['given_on'] ?? now()->toDateString();
            $v = $books->post($companyId, [
                'voucher_type' => 'cash_payment', 'voucher_date' => $given, 'amount' => (float) $d['amount'],
                'counterpart_account_id' => app(ChartOfAccountsService::class)->systemAccount($companyId, 'landscape_petty')->id,
                'narration' => 'Landscape petty cash given to '.$name.($project ? ' for '.$project->project_no.' '.$project->title : '').(filled($d['note'] ?? null) ? ' · '.$d['note'] : ''),
                'source_type' => 'landscape_petty_cash', 'source_id' => $group,
            ], $request->user()->id);
            if ($locationId) {
                $v->forceFill(['location_id' => $locationId])->save();
            }

            return LandscapePettyCash::create([
                'company_id' => $companyId, 'location_id' => $locationId, 'project_id' => $project?->id, 'scope' => $d['scope'], 'user_id' => $d['scope'] === 'person' ? ($d['user_id'] ?? null) : null,
                'given_to' => $name, 'amount' => round((float) $d['amount'], 2), 'given_on' => $given, 'note' => $d['note'] ?? null, 'voucher_group' => $group, 'created_by' => $request->user()->id,
            ]);
        });

        return $this->created($this->pettyRow($row), 'Petty cash recorded in the landscape cash book.');
    }

    public function pettyCashCancel(Request $request, LandscapePettyCash $landscapePettyCash, AccountingEngine $books): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        abort_unless((string) $landscapePettyCash->company_id === (string) $request->attributes->get('company')->id, 404);
        if ($landscapePettyCash->status !== 'given') {
            throw ValidationException::withMessages(['status' => 'This entry is already cancelled.']);
        }
        if (LandscapePettySpend::where('petty_cash_id', $landscapePettyCash->id)->where('status', 'active')->exists()) {
            throw ValidationException::withMessages(['status' => 'Some of this cash is already spent or handed back. Cancel those lines first.']);
        }
        DB::transaction(function () use ($landscapePettyCash, $books) {
            $landscapePettyCash->update(['status' => 'cancelled']);
            if ($landscapePettyCash->voucher_group) {
                $books->cancelBySource('landscape_petty_cash', $landscapePettyCash->voucher_group);
            }
        });

        return $this->ok($this->pettyRow($landscapePettyCash->fresh()), 'Petty cash entry cancelled.');
    }

    /** Cash available in a branch's cash book (cash ledger, posted vouchers of that branch). */
    private function cashAt(int|string $companyId, ?string $locationId): float
    {
        $cash = app(ChartOfAccountsService::class)->systemAccount($companyId, 'cash');
        $q = \App\Models\AccountingEntry::query()->where('company_id', $companyId)->where('ledger_account_id', $cash->id)
            ->whereHas('voucher', function ($v) use ($locationId) {
                $v->posted();
                if ($locationId) {
                    $v->where('location_id', $locationId);
                }
            });

        return (float) $q->sum('debit') - (float) $q->sum('credit');
    }

    private function pettyLocation(int|string $companyId, ?LandscapeProject $project): ?string
    {
        return $project?->location_id
            ?: Location::forCompany($companyId)->where('is_landscape', true)->where('is_active', true)->value('id')
            ?: \App\Support\BranchScope::defaultFor($companyId);
    }

    public function pettySpend(Request $request, LandscapePettyCash $landscapePettyCash): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->ownPetty($request, $landscapePettyCash);
        $d = $request->validate([
            'amount'     => ['required', 'numeric', 'gt:0', 'max:99999999'],
            'what'       => ['required', 'string', 'max:200'],
            'category'   => ['nullable', Rule::in(['plants', 'material', 'transport', 'fuel', 'food', 'site_visit', 'other'])],
            'project_id' => ['nullable', 'uuid'],
            'spent_on'   => ['nullable', 'date'],
        ]);
        $this->assertBalance($landscapePettyCash, (float) $d['amount']);
        $project = null;
        $pid = $d['project_id'] ?? $landscapePettyCash->project_id;
        if (filled($pid)) {
            $project = LandscapeProject::query()->where('company_id', $landscapePettyCash->company_id)->findOrFail($pid);
            $this->own($request, $project);
            $this->assertWorking($project);
        }
        $row = DB::transaction(function () use ($request, $landscapePettyCash, $d, $project) {
            $spend = LandscapePettySpend::create([
                'company_id' => $landscapePettyCash->company_id, 'petty_cash_id' => $landscapePettyCash->id, 'project_id' => $project?->id, 'kind' => 'spend',
                'category' => $d['category'] ?? 'other', 'what' => $d['what'], 'amount' => round((float) $d['amount'], 2), 'spent_on' => $d['spent_on'] ?? now()->toDateString(), 'created_by' => $request->user()->id,
            ]);
            if ($project) {
                // The spend is charged to the project as an expense.
                LandscapeWorkEntry::create([
                    'company_id' => $project->company_id, 'project_id' => $project->id, 'work_date' => $spend->spent_on, 'type' => 'expense', 'category' => $spend->category,
                    'name' => $spend->what, 'qty' => 1, 'rate' => $spend->amount, 'amount' => $spend->amount, 'notes' => 'Paid from petty cash ('.$landscapePettyCash->given_to.')',
                    'created_by' => $request->user()->id, 'petty_spend_id' => $spend->id,
                ]);
            }

            return $spend;
        });

        return $this->created($this->pettyRow($landscapePettyCash->fresh()), 'Spend noted'.($project ? ' and charged to the project.' : '.'));
    }

    public function pettyHandBack(Request $request, LandscapePettyCash $landscapePettyCash, AccountingEngine $books): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->ownPetty($request, $landscapePettyCash);
        $d = $request->validate(['amount' => ['required', 'numeric', 'gt:0', 'max:99999999'], 'spent_on' => ['nullable', 'date']]);
        $this->assertBalance($landscapePettyCash, (float) $d['amount']);
        DB::transaction(function () use ($request, $landscapePettyCash, $d, $books) {
            $group = (string) \Illuminate\Support\Str::uuid();
            $on = $d['spent_on'] ?? now()->toDateString();
            $v = $books->post($landscapePettyCash->company_id, [
                'voucher_type' => 'cash_receipt', 'voucher_date' => $on, 'amount' => (float) $d['amount'],
                'counterpart_account_id' => app(ChartOfAccountsService::class)->systemAccount($landscapePettyCash->company_id, 'landscape_petty')->id,
                'narration' => 'Unspent landscape petty cash handed back by '.$landscapePettyCash->given_to,
                'source_type' => 'landscape_petty_return', 'source_id' => $group,
            ], $request->user()->id);
            if ($landscapePettyCash->location_id) {
                $v->forceFill(['location_id' => $landscapePettyCash->location_id])->save();
            }
            LandscapePettySpend::create([
                'company_id' => $landscapePettyCash->company_id, 'petty_cash_id' => $landscapePettyCash->id, 'project_id' => null, 'kind' => 'return',
                'what' => 'Unspent cash handed back', 'amount' => round((float) $d['amount'], 2), 'spent_on' => $on, 'voucher_group' => $group, 'created_by' => $request->user()->id,
            ]);
        });

        return $this->created($this->pettyRow($landscapePettyCash->fresh()), 'Unspent cash is back in the landscape cash book.');
    }

    public function pettySpendCancel(Request $request, LandscapePettySpend $landscapePettySpend, AccountingEngine $books): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $petty = LandscapePettyCash::findOrFail($landscapePettySpend->petty_cash_id);
        $this->ownPetty($request, $petty);
        if ($landscapePettySpend->status !== 'active') {
            throw ValidationException::withMessages(['status' => 'This line is already cancelled.']);
        }
        $project = filled($landscapePettySpend->project_id) ? LandscapeProject::find($landscapePettySpend->project_id) : null;
        if ($project) {
            $this->assertWorking($project);
        }
        DB::transaction(function () use ($landscapePettySpend, $books) {
            $landscapePettySpend->update(['status' => 'cancelled']);
            LandscapeWorkEntry::where('petty_spend_id', $landscapePettySpend->id)->delete();
            if ($landscapePettySpend->voucher_group) {
                $books->cancelBySource('landscape_petty_return', $landscapePettySpend->voucher_group);
            }
        });

        return $this->ok($this->pettyRow($petty->fresh()), 'Line cancelled.');
    }

    private function ownPetty(Request $request, LandscapePettyCash $p): void
    {
        abort_unless((string) $p->company_id === (string) $request->attributes->get('company')->id, 404);
        if ($p->status !== 'given') {
            throw ValidationException::withMessages(['status' => 'This petty cash entry is cancelled.']);
        }
    }

    private function assertBalance(LandscapePettyCash $p, float $amount): void
    {
        $balance = $this->pettyBalance($p);
        if ($amount > $balance + 0.005) {
            throw ValidationException::withMessages(['amount' => 'Only ₹'.number_format($balance, 2).' is still with '.$p->given_to.' from this cash.']);
        }
    }

    private function pettyBalance(LandscapePettyCash $p): float
    {
        $used = (float) LandscapePettySpend::where('petty_cash_id', $p->id)->where('status', 'active')->sum('amount');

        return round((float) $p->amount - $used, 2);
    }

    /** @return array<string, mixed> */
    public function pettyRow(LandscapePettyCash $r): array
    {
        $lines = LandscapePettySpend::where('petty_cash_id', $r->id)->orderBy('spent_on')->orderBy('created_at')->get();
        $live = $lines->where('status', 'active');
        $spent = round((float) $live->where('kind', 'spend')->sum('amount'), 2);
        $back = round((float) $live->where('kind', 'return')->sum('amount'), 2);

        return [
            'id' => $r->id, 'scope' => $r->scope, 'given_to' => $r->given_to, 'user_id' => $r->user_id, 'project_id' => $r->project_id, 'project' => $r->project_id ? LandscapeProject::query()->whereKey($r->project_id)->value('title') : null, 'amount' => (float) $r->amount,
            'given_on' => $r->given_on->toDateString(), 'note' => $r->note, 'status' => $r->status,
            'spent' => $spent, 'handed_back' => $back, 'balance' => round((float) $r->amount - $spent - $back, 2),
            'lines' => $lines->map(fn ($l) => ['id' => $l->id, 'kind' => $l->kind, 'what' => $l->what, 'category' => $l->category, 'amount' => (float) $l->amount, 'spent_on' => $l->spent_on->toDateString(), 'status' => $l->status, 'project_id' => $l->project_id])->values(),
        ];
    }

    // ───────── Plants issued to / returned from a project ─────────

    public function issuePlants(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $this->assertWorking($landscapeProject);
        $d = $this->movementData($request);
        $product = Product::query()->forCompany($landscapeProject->company_id)->findOrFail($d['product_id']);
        $locationId = $this->movementLocation($request, $landscapeProject, $d);
        $stock = app(LocationStockService::class);
        $inventory = app(InventoryService::class);

        DB::transaction(function () use ($request, $landscapeProject, $d, $product, $locationId, $stock, $inventory) {
            $product = Product::query()->lockForUpdate()->findOrFail($product->id);
            $qty = (float) $d['qty'];
            $stock->assertAvailable($landscapeProject->company_id, $locationId, $product->id, $qty, $product->name);
            $taken = $inventory->consumeBatchesFifo($product->id, $qty, $locationId);
            $cost = $inventory->costOfTaken($taken, $qty, (float) $product->cost_price);
            $m = LandscapePlantMovement::create([
                'company_id' => $landscapeProject->company_id, 'project_id' => $landscapeProject->id, 'type' => 'issue', 'movement_no' => $this->nextNo($landscapeProject->company_id, 'issue'),
                'product_id' => $product->id, 'product_name' => $product->name, 'qty' => $qty, 'cost_rate' => $cost, 'bill_rate' => $this->billRate($landscapeProject, $product, $d),
                'amount' => 0, 'location_id' => $locationId, 'moved_on' => $d['moved_on'] ?? now()->toDateString(), 'status' => 'done', 'note' => $d['note'] ?? null, 'requested_by' => $request->user()->id,
            ]);
            $m->update(['amount' => round($qty * (float) $m->bill_rate, 2)]);
            $inventory->post(product: $product, direction: 'out', qty: $qty, unitCost: $cost, referenceType: 'landscape_issue', referenceId: $m->id, note: "Plants issued to {$landscapeProject->project_no} ({$m->movement_no})", userId: $request->user()->id);
            $product->save();
            $stock->adjust($landscapeProject->company_id, $locationId, $product->id, 'out', $qty);
            // The cost is charged to the project (it shows with the day's expenses).
            LandscapeWorkEntry::create([
                'company_id' => $landscapeProject->company_id, 'project_id' => $landscapeProject->id, 'work_date' => $m->moved_on, 'type' => 'expense', 'category' => 'plants',
                'name' => "Plants issued {$m->movement_no} — {$product->name} × {$qty}", 'qty' => 1, 'rate' => round($qty * $cost, 2), 'amount' => round($qty * $cost, 2),
                'notes' => 'Delivery issue from stock', 'created_by' => $request->user()->id, 'movement_id' => $m->id,
            ]);
        });

        return $this->respond($request, $landscapeProject, 'Plants issued to the project. The cost is charged to it; no bill is made.', true);
    }

    public function cancelIssue(Request $request, LandscapePlantMovement $landscapePlantMovement): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $m = $landscapePlantMovement;
        $project = LandscapeProject::findOrFail($m->project_id);
        $this->own($request, $project);
        $this->assertWorking($project);
        if ($m->type !== 'issue' || $m->status !== 'done') {
            throw ValidationException::withMessages(['status' => 'Only a plant issue that is still active can be cancelled.']);
        }
        $issued = (float) LandscapePlantMovement::where('project_id', $project->id)->where('product_id', $m->product_id)->where('type', 'issue')->where('status', 'done')->sum('qty');
        $back = (float) LandscapePlantMovement::where('project_id', $project->id)->where('product_id', $m->product_id)->where('type', 'return')->whereIn('status', ['done', 'pending'])->sum('qty');
        if ($issued - (float) $m->qty < $back - 0.0001) {
            throw ValidationException::withMessages(['status' => 'Some of these plants were already returned (or a return is waiting). Reject that return first.']);
        }
        $inventory = app(InventoryService::class);
        $stock = app(LocationStockService::class);
        DB::transaction(function () use ($request, $project, $m, $inventory, $stock) {
            $product = Product::query()->lockForUpdate()->findOrFail($m->product_id);
            $qty = (float) $m->qty;
            $inventory->post(product: $product, direction: 'in', qty: $qty, unitCost: (float) $m->cost_rate, referenceType: 'landscape_issue_cancel', referenceId: $m->id, note: "Plant issue {$m->movement_no} cancelled ({$project->project_no})", userId: $request->user()->id);
            $product->save();
            $inventory->restoreBatchesFifo($product->id, $qty, $m->location_id);
            $stock->adjust($project->company_id, $m->location_id, $product->id, 'in', $qty);
            LandscapeWorkEntry::where('movement_id', $m->id)->delete();
            $m->update(['status' => 'cancelled', 'approved_by' => $request->user()->id, 'approved_at' => now()]);
        });

        return $this->respond($request, $project, 'Plant issue cancelled. The plants are back in stock and the cost is removed from the project.');
    }

    public function returnPlants(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $this->own($request, $landscapeProject);
        $this->assertWorking($landscapeProject);
        $d = $this->movementData($request);
        $product = Product::query()->forCompany($landscapeProject->company_id)->findOrFail($d['product_id']);
        $issued = (float) LandscapePlantMovement::where('project_id', $landscapeProject->id)->where('product_id', $product->id)->where('type', 'issue')->where('status', 'done')->sum('qty');
        $back = (float) LandscapePlantMovement::where('project_id', $landscapeProject->id)->where('product_id', $product->id)->where('type', 'return')->whereIn('status', ['done', 'pending'])->sum('qty');
        if ((float) $d['qty'] > $issued - $back + 0.0001) {
            throw ValidationException::withMessages(['qty' => 'Only '.max(0, $issued - $back)." of {$product->name} can still be returned from this project."]);
        }
        $locationId = $this->movementLocation($request, $landscapeProject, $d);
        $issue = LandscapePlantMovement::where('project_id', $landscapeProject->id)->where('product_id', $product->id)->where('type', 'issue')->where('status', 'done')->latest('created_at')->first();
        $m = LandscapePlantMovement::create([
            'company_id' => $landscapeProject->company_id, 'project_id' => $landscapeProject->id, 'type' => 'return', 'movement_no' => $this->nextNo($landscapeProject->company_id, 'return'),
            'product_id' => $product->id, 'product_name' => $product->name, 'qty' => (float) $d['qty'], 'cost_rate' => (float) ($issue?->cost_rate ?? $product->cost_price),
            'bill_rate' => isset($d['bill_rate']) ? (float) $d['bill_rate'] : (float) ($issue?->bill_rate ?? $product->retail_price),
            'amount' => round((float) $d['qty'] * (isset($d['bill_rate']) ? (float) $d['bill_rate'] : (float) ($issue?->bill_rate ?? $product->retail_price)), 2),
            'location_id' => $locationId, 'moved_on' => $d['moved_on'] ?? now()->toDateString(), 'status' => 'pending', 'note' => $d['note'] ?? null, 'requested_by' => $request->user()->id,
        ]);
        $msg = 'Return sent for the sales manager\'s approval.';
        if ($request->user()->hasPermission('landscape.approve_return', $landscapeProject->company_id)) {
            $this->applyReturn($request, $landscapeProject, $m);
            $msg = 'Return approved and the plants are back in stock. Only quoted (billed) plants are deducted from what the customer owes.';
        }

        return $this->respond($request, $landscapeProject, $msg, true);
    }

    public function approveReturn(Request $request, LandscapePlantMovement $landscapePlantMovement): JsonResponse
    {
        abort_unless($request->user()->hasPermission('landscape.approve_return', $request->attributes->get('company')->id), 403);
        $project = LandscapeProject::findOrFail($landscapePlantMovement->project_id);
        $this->own($request, $project);
        if ($landscapePlantMovement->type !== 'return' || $landscapePlantMovement->status !== 'pending') {
            throw ValidationException::withMessages(['status' => 'Only a return waiting for approval can be approved.']);
        }
        $this->applyReturn($request, $project, $landscapePlantMovement);

        return $this->respond($request, $project, 'Return approved and the plants are back in stock. Only quoted (billed) plants are deducted from what the customer owes.');
    }

    public function rejectReturn(Request $request, LandscapePlantMovement $landscapePlantMovement): JsonResponse
    {
        abort_unless($request->user()->hasPermission('landscape.approve_return', $request->attributes->get('company')->id), 403);
        $project = LandscapeProject::findOrFail($landscapePlantMovement->project_id);
        $this->own($request, $project);
        if ($landscapePlantMovement->type !== 'return' || $landscapePlantMovement->status !== 'pending') {
            throw ValidationException::withMessages(['status' => 'Only a return waiting for approval can be rejected.']);
        }
        $d = $request->validate(['reason' => ['required', 'string', 'max:300']]);
        $landscapePlantMovement->update(['status' => 'rejected', 'reject_reason' => $d['reason'], 'approved_by' => $request->user()->id, 'approved_at' => now()]);

        return $this->respond($request, $project, 'Return rejected.');
    }

    private function applyReturn(Request $request, LandscapeProject $project, LandscapePlantMovement $m): void
    {
        $inventory = app(InventoryService::class);
        $stock = app(LocationStockService::class);
        DB::transaction(function () use ($request, $project, $m, $inventory, $stock) {
            $product = Product::query()->lockForUpdate()->findOrFail($m->product_id);
            $qty = (float) $m->qty;
            $inventory->post(product: $product, direction: 'in', qty: $qty, unitCost: (float) $m->cost_rate, referenceType: 'landscape_return', referenceId: $m->id, note: "Plants returned from {$project->project_no} ({$m->movement_no})", userId: $request->user()->id);
            $product->save();
            $inventory->restoreBatchesFifo($product->id, $qty, $m->location_id);
            $stock->adjust($project->company_id, $m->location_id, $product->id, 'in', $qty);
            $cost = round($qty * (float) $m->cost_rate, 2);
            LandscapeWorkEntry::create([
                'company_id' => $project->company_id, 'project_id' => $project->id, 'work_date' => $m->moved_on, 'type' => 'expense', 'category' => 'plants',
                'name' => "Plants returned {$m->movement_no} — {$product->name} × {$qty}", 'qty' => 1, 'rate' => -$cost, 'amount' => -$cost,
                'notes' => 'Returned to stock', 'created_by' => $request->user()->id, 'movement_id' => $m->id,
            ]);
            $m->update(['status' => 'done', 'approved_by' => $request->user()->id, 'approved_at' => now()]);
        });
    }

    /** @return array<string, mixed> */
    private function movementData(Request $request): array
    {
        return $request->validate([
            'product_id'  => ['required', 'uuid'],
            'qty'         => ['required', 'numeric', 'gt:0', 'max:9999999'],
            'location_id' => ['nullable', 'uuid'],
            'moved_on'    => ['nullable', 'date'],
            'bill_rate'   => ['nullable', 'numeric', 'min:0'],
            'note'        => ['nullable', 'string', 'max:300'],
        ]);
    }

    /** The branch the plants come from / go back to: the one chosen, else the project's own branch. */
    private function movementLocation(Request $request, LandscapeProject $p, array $d): ?string
    {
        $id = $d['location_id'] ?? $p->location_id;
        if (filled($id) && ! Location::forCompany($p->company_id)->where('is_active', true)->whereKey($id)->exists()) {
            throw ValidationException::withMessages(['location_id' => 'That branch does not belong to this company.']);
        }

        return $id ?: app(LocationStockService::class)->defaultLocation($p->company_id)?->id;
    }

    /** What the customer is billed per plant: the rate typed, else the approved estimate's rate for it, else the retail price. */
    private function billRate(LandscapeProject $p, Product $product, array $d): float
    {
        if (isset($d['bill_rate'])) {
            return (float) $d['bill_rate'];
        }
        $line = $p->approved_estimate_id ? \App\Models\LandscapeEstimateItem::where('estimate_id', $p->approved_estimate_id)->where('product_id', $product->id)->first() : null;

        return (float) ($line?->rate ?? $product->retail_price);
    }

    private function nextNo(int|string $companyId, string $type): string
    {
        $n = LandscapePlantMovement::where('company_id', $companyId)->where('type', $type)->count() + 1;

        return ($type === 'issue' ? 'LDI-' : 'LRV-').str_pad((string) $n, 4, '0', STR_PAD_LEFT);
    }

    // ───────── helpers ─────────

    private function respond(Request $request, LandscapeProject $p, string $message, bool $created = false): JsonResponse
    {
        $data = app(LandscapeWorkController::class)->show($request, $p->fresh())->getData(true)['data'];

        return $created ? $this->created($data, $message) : $this->ok($data, $message);
    }

    private function assertOpen(LandscapeProject $p): void
    {
        if (in_array($p->status, ['cancelled'], true)) {
            throw ValidationException::withMessages(['status' => 'This project is cancelled.']);
        }
    }

    private function assertWorking(LandscapeProject $p): void
    {
        if (! in_array($p->status, ['approved', 'in_progress'], true)) {
            throw ValidationException::withMessages(['status' => $p->status === 'completed' ? 'The work is completed. This can no longer be changed.' : 'Approve the estimate and make the work order first.']);
        }
    }

    private function own(Request $request, LandscapeProject $p): void
    {
        abort_unless($request->user()->is_super_admin || (string) $p->company_id === (string) $request->attributes->get('company')->id, 404);
    }

    private function allow(Request $request, string $permission): void
    {
        abort_unless($request->user()->hasPermission($permission, $request->attributes->get('company')->id), 403);
    }
}
