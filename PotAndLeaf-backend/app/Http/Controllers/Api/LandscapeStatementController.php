<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\LandscapeDailyStatement;
use App\Models\LandscapeProject;
use App\Models\LandscapeWorkEntry;
use App\Models\Location;
use App\Support\Api\ApiResponse;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * The paper "Daily Work Statement — Landscape": per day and landscape branch, the sites worked
 * (workers, cash paid, materials, bill / cash received) plus other receipts and payments, and the cash balance.
 */
class LandscapeStatementController extends Controller
{
    use ApiResponse;

    public function show(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        $companyId = $this->companyId($request);
        $data = $request->validate(['date' => ['required', 'date'], 'location_id' => ['required', 'uuid']]);
        $this->division($companyId, $data['location_id']);

        $row = LandscapeDailyStatement::query()->where('company_id', $companyId)->where('location_id', $data['location_id'])->whereDate('statement_date', $data['date'])->first();
        $previous = LandscapeDailyStatement::query()->where('company_id', $companyId)->where('location_id', $data['location_id'])->whereDate('statement_date', '<', $data['date'])->orderByDesc('statement_date')->first();

        return $this->ok([
            'statement' => $row ? $this->row($row) : null,
            'opening_from_previous' => $previous ? (float) $previous->closing_balance : 0.0,
            'previous_date' => $previous?->statement_date?->toDateString(),
            'projects' => LandscapeProject::query()->forCompany($companyId)->where('location_id', $data['location_id'])->whereIn('status', ['enquiry', 'quoted', 'approved', 'in_progress'])->orderByDesc('created_at')->limit(300)
                ->get(['id', 'project_no', 'title', 'customer_name', 'service_type', 'site_area_sqft', 'status'])
                ->map(fn ($p) => ['id' => $p->id, 'label' => $p->project_no.' · '.$p->title.($p->customer_name ? ' · '.$p->customer_name : ''), 'party' => $p->customer_name ?: $p->title, 'work_type' => LandscapeProject::SERVICES[$p->service_type] ?? $p->service_type, 'sqft' => $p->site_area_sqft !== null ? (float) $p->site_area_sqft : null, 'status' => $p->status]),
            'can' => ['manage' => $request->user()->hasPermission('landscape.manage', $companyId)],
        ]);
    }

    public function index(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        $companyId = $this->companyId($request);
        $rows = LandscapeDailyStatement::query()->where('company_id', $companyId)
            ->when(filled($request->query('location_id')), fn ($q) => $q->where('location_id', $request->query('location_id')))
            ->orderByDesc('statement_date')->limit(60)->get()
            ->map(fn ($s) => ['id' => $s->id, 'date' => $s->statement_date->toDateString(), 'location_id' => $s->location_id, 'sites' => count($s->sites ?? []), 'receipts' => (float) $s->total_receipts, 'payments' => (float) $s->total_payments, 'closing' => (float) $s->closing_balance]);

        return $this->ok($rows);
    }

    public function save(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $companyId = $this->companyId($request);
        $data = $request->validate([
            'date'          => ['required', 'date'],
            'location_id'   => ['required', 'uuid'],
            'opening_balance' => ['nullable', 'numeric'],
            'notes'         => ['nullable', 'string', 'max:2000'],
            'sites'         => ['nullable', 'array', 'max:30'],
            'sites.*.project_id' => ['nullable', 'uuid', Rule::exists('landscape_projects', 'id')->where('company_id', $companyId)],
            'sites.*.party_name' => ['nullable', 'string', 'max:160'],
            'sites.*.work_type'  => ['nullable', 'string', 'max:80'],
            'sites.*.sqft'       => ['nullable', 'numeric', 'min:0'],
            'sites.*.workers'    => ['nullable', 'array', 'max:40'],
            'sites.*.workers.*.name' => ['nullable', 'string', 'max:80'],
            'sites.*.workers.*.wage' => ['nullable', 'numeric', 'min:0'],
            'sites.*.payments'   => ['nullable', 'array', 'max:40'],
            'sites.*.payments.*.name'   => ['nullable', 'string', 'max:120'],
            'sites.*.payments.*.amount' => ['nullable', 'numeric', 'min:0'],
            'sites.*.materials'  => ['nullable', 'array', 'max:40'],
            'sites.*.materials.*.name'   => ['nullable', 'string', 'max:120'],
            'sites.*.materials.*.amount' => ['nullable', 'numeric', 'min:0'],
            'sites.*.work_status'   => ['nullable', 'string', 'max:60'],
            'sites.*.extra'         => ['nullable', 'array', 'max:12'],
            'sites.*.extra.*.label' => ['nullable', 'string', 'max:60'],
            'sites.*.extra.*.value' => ['nullable', 'string', 'max:200'],
            'sites.*.bill_amount'   => ['nullable', 'numeric', 'min:0'],
            'sites.*.cash_received' => ['nullable', 'numeric', 'min:0'],
            'other_receipts'  => ['nullable', 'array', 'max:40'],
            'other_receipts.*.name'   => ['nullable', 'string', 'max:120'],
            'other_receipts.*.amount' => ['nullable', 'numeric', 'min:0'],
            'other_payments'  => ['nullable', 'array', 'max:40'],
            'other_payments.*.name'   => ['nullable', 'string', 'max:120'],
            'other_payments.*.amount' => ['nullable', 'numeric', 'min:0'],
        ]);
        $this->division($companyId, $data['location_id']);

        $lines = fn ($rows) => collect($rows ?? [])->filter(fn ($r) => filled($r['name'] ?? null) || (float) ($r['amount'] ?? 0) > 0)->map(fn ($r) => ['name' => trim((string) ($r['name'] ?? '')), 'amount' => round((float) ($r['amount'] ?? 0), 2)])->values()->all();
        $sum = fn ($rows) => round(collect($rows)->sum('amount'), 2);

        $sites = [];
        foreach ($data['sites'] ?? [] as $s) {
            $payments = $lines($s['payments'] ?? []);
            $materials = $lines($s['materials'] ?? []);
            $bill = round((float) ($s['bill_amount'] ?? 0), 2);
            $cash = round((float) ($s['cash_received'] ?? 0), 2);
            $site = [
                'project_id' => $s['project_id'] ?? null, 'party_name' => trim((string) ($s['party_name'] ?? '')), 'work_type' => trim((string) ($s['work_type'] ?? '')),
                'sqft' => isset($s['sqft']) && $s['sqft'] !== '' ? (float) $s['sqft'] : null,
                'workers' => collect($s['workers'] ?? [])->map(fn ($w) => ['name' => trim((string) ($w['name'] ?? '')), 'wage' => round((float) ($w['wage'] ?? 0), 2)])->filter(fn ($w) => $w['name'] !== '')->values()->all(),
                'workers_total' => 0.0,
                'payments' => $payments, 'payments_total' => $sum($payments), 'materials' => $materials, 'materials_total' => $sum($materials),
                'extra' => collect($s['extra'] ?? [])->filter(fn ($x) => filled($x['label'] ?? null))->map(fn ($x) => ['label' => trim($x['label']), 'value' => trim((string) ($x['value'] ?? ''))])->values()->all(),
                'work_status' => trim((string) ($s['work_status'] ?? '')), 'bill_amount' => $bill, 'cash_received' => $cash, 'balance' => round($bill - $cash, 2),
            ];
            if (! $payments && ! $materials && ! $site['workers'] && ! $site['extra'] && ! $bill && ! $cash && ($site['project_id'] || ($site['party_name'] === '' && $site['work_status'] === ''))) {
                continue; // an empty column, or an active project nothing happened on today
            }
            $site['workers_total'] = round(collect($site['workers'])->sum('wage'), 2);
            // The same project is one site on the sheet: merge repeats instead of listing it twice.
            $at = $site['project_id'] ? collect($sites)->search(fn ($x) => $x['project_id'] === $site['project_id']) : false;
            if ($at === false) {
                $sites[] = $site;
                continue;
            }
            $m = $sites[$at];
            foreach (['workers', 'payments', 'materials'] as $k) {
                $m[$k] = array_values(array_merge($m[$k], $site[$k]));
            }
            $m['workers_total'] = round($m['workers_total'] + $site['workers_total'], 2);
            $m['payments_total'] = round($m['payments_total'] + $site['payments_total'], 2);
            $m['materials_total'] = round($m['materials_total'] + $site['materials_total'], 2);
            $m['bill_amount'] = round($m['bill_amount'] + $site['bill_amount'], 2);
            $m['cash_received'] = round($m['cash_received'] + $site['cash_received'], 2);
            $m['balance'] = round($m['bill_amount'] - $m['cash_received'], 2);
            $m['extra'] = array_values(array_merge($m['extra'] ?? [], $site['extra']));
            $m['work_status'] = $m['work_status'] !== '' ? $m['work_status'] : $site['work_status'];
            $sites[$at] = $m;
        }
        $otherR = $lines($data['other_receipts'] ?? []);
        $otherP = $lines($data['other_payments'] ?? []);
        $receipts = round(collect($sites)->sum('cash_received') + $sum($otherR), 2);
        // total cash paid out = workers' wages + cash paid for the work + other payments
        $payments = round(collect($sites)->sum(fn ($x) => $x['payments_total'] + $x['workers_total']) + $sum($otherP), 2);
        $opening = round((float) ($data['opening_balance'] ?? 0), 2);

        $st = DB::transaction(function () use ($request, $companyId, $data, $sites, $otherR, $otherP, $receipts, $payments, $opening) {
            $st = LandscapeDailyStatement::query()->where('company_id', $companyId)->where('location_id', $data['location_id'])->whereDate('statement_date', $data['date'])->first()
                ?? new LandscapeDailyStatement(['company_id' => $companyId, 'location_id' => $data['location_id'], 'created_by' => $request->user()->id]);
            $st->fill([
                'statement_date' => $data['date'], 'opening_balance' => $opening, 'sites' => $sites, 'other_receipts' => $otherR, 'other_payments' => $otherP,
                'total_receipts' => $receipts, 'total_payments' => $payments, 'closing_balance' => round($opening + $receipts - $payments, 2), 'notes' => $data['notes'] ?? null,
            ])->save();
            $this->syncProjectCosts($st);
            $this->postCashBook($st, $request->user()->id);

            return $st;
        });

        return $this->ok(['statement' => $this->row($st), 'synced' => $this->syncedCount($st)], 'Daily statement saved.');
    }

    /** One project's part of a day's sheet (workers, cash payments, materials), for the project page's day pop-up. */
    public function projectDay(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        abort_unless($request->user()->is_super_admin || (string) $landscapeProject->company_id === (string) $this->companyId($request), 404);
        $date = $request->validate(['date' => ['required', 'date']])['date'];
        $st = $landscapeProject->location_id
            ? LandscapeDailyStatement::query()->where('company_id', $landscapeProject->company_id)->where('location_id', $landscapeProject->location_id)->whereDate('statement_date', $date)->first()
            : null;
        $site = collect($st?->sites ?? [])->firstWhere('project_id', $landscapeProject->id);

        // Helpers for a quicker form: the latest earlier day's workers, and every worker's last wage on this branch's sheets.
        $recent = $landscapeProject->location_id
            ? LandscapeDailyStatement::query()->where('company_id', $landscapeProject->company_id)->where('location_id', $landscapeProject->location_id)->whereDate('statement_date', '<', $date)->orderByDesc('statement_date')->limit(60)->get()
            : collect();
        $previous = null;
        $known = [];
        foreach ($recent as $r) {
            foreach ($r->sites ?? [] as $x) {
                foreach ($x['workers'] ?? [] as $w) {
                    if (filled($w['name'] ?? null) && ! isset($known[$w['name']]) && (float) ($w['wage'] ?? 0) > 0) {
                        $known[$w['name']] = (float) $w['wage'];
                    }
                }
                if ($previous === null && ($x['project_id'] ?? null) === $landscapeProject->id && ! empty($x['workers'])) {
                    $previous = ['date' => $r->statement_date->toDateString(), 'workers' => $x['workers']];
                }
            }
        }

        return $this->ok([
            'workers' => $site['workers'] ?? [], 'payments' => $site['payments'] ?? [], 'materials' => $site['materials'] ?? [], 'work_status' => $site['work_status'] ?? '', 'extra' => $site['extra'] ?? [],
            'previous' => $previous, 'known_workers' => collect($known)->map(fn ($wage, $name) => ['name' => $name, 'wage' => $wage])->values()->all(),
        ]);
    }

    /** Save one project's day (replaces that project's lines for the day) without touching other sites on the branch's sheet. */
    public function saveProjectDay(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        // HO may work on any company's project: the sheet belongs to the project's own company.
        $companyId = $request->user()->is_super_admin ? $landscapeProject->company_id : $this->companyId($request);
        abort_unless((string) $landscapeProject->company_id === (string) $companyId, 404);
        if (! in_array($landscapeProject->status, ['approved', 'in_progress'], true) || ! $landscapeProject->location_id) {
            throw \Illuminate\Validation\ValidationException::withMessages(['date' => 'Work can be entered only for an approved or running project.']);
        }
        $in = $request->validate([
            'date' => ['required', 'date'], 'work_status' => ['nullable', 'string', 'max:60'],
            'workers' => ['nullable', 'array', 'max:40'], 'workers.*.name' => ['nullable', 'string', 'max:80'], 'workers.*.wage' => ['nullable', 'numeric', 'min:0'],
            'extra' => ['nullable', 'array', 'max:12'], 'extra.*.label' => ['nullable', 'string', 'max:60'], 'extra.*.value' => ['nullable', 'string', 'max:200'],
            'payments' => ['nullable', 'array', 'max:40'], 'payments.*.name' => ['nullable', 'string', 'max:120'], 'payments.*.amount' => ['nullable', 'numeric', 'min:0'],
            'materials' => ['nullable', 'array', 'max:40'], 'materials.*.name' => ['nullable', 'string', 'max:120'], 'materials.*.amount' => ['nullable', 'numeric', 'min:0'],
        ]);
        $loc = $landscapeProject->location_id;
        $st = LandscapeDailyStatement::query()->where('company_id', $companyId)->where('location_id', $loc)->whereDate('statement_date', $in['date'])->first();
        $previous = LandscapeDailyStatement::query()->where('company_id', $companyId)->where('location_id', $loc)->whereDate('statement_date', '<', $in['date'])->orderByDesc('statement_date')->first();

        $sites = collect($st?->sites ?? [])->map(fn ($x) => $x)->all();
        $mine = [
            'project_id' => $landscapeProject->id, 'party_name' => $landscapeProject->customer_name ?: $landscapeProject->title,
            'work_type' => LandscapeProject::SERVICES[$landscapeProject->service_type] ?? $landscapeProject->service_type,
            'sqft' => $landscapeProject->site_area_sqft !== null ? (float) $landscapeProject->site_area_sqft : null,
            'workers' => $in['workers'] ?? [], 'payments' => $in['payments'] ?? [], 'materials' => $in['materials'] ?? [], 'work_status' => $in['work_status'] ?? '', 'extra' => $in['extra'] ?? [],
            'bill_amount' => 0, 'cash_received' => 0,
        ];
        $at = collect($sites)->search(fn ($x) => ($x['project_id'] ?? null) === $landscapeProject->id);
        if ($at !== false) {
            // keep the bill / cash-received figures typed elsewhere for this site
            $mine['bill_amount'] = $sites[$at]['bill_amount'] ?? 0;
            $mine['cash_received'] = $sites[$at]['cash_received'] ?? 0;
            $sites[$at] = $mine;
        } else {
            $sites[] = $mine;
        }
        $request->merge([
            'date' => $in['date'], 'location_id' => $loc,
            'opening_balance' => $st ? (float) $st->opening_balance : ($previous ? (float) $previous->closing_balance : 0),
            'notes' => $st?->notes, 'sites' => array_values($sites),
            'other_receipts' => $st?->other_receipts ?? [], 'other_payments' => $st?->other_payments ?? [],
        ]);

        return $this->save($request);
    }

    public function destroy(Request $request, LandscapeDailyStatement $landscapeDailyStatement): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        abort_unless((string) $landscapeDailyStatement->company_id === (string) $this->companyId($request), 404);
        DB::transaction(function () use ($landscapeDailyStatement) {
            app(\App\Services\AccountingEngine::class)->cancelBySource('landscape_daily', (string) $landscapeDailyStatement->id);
            LandscapeWorkEntry::where('statement_id', $landscapeDailyStatement->id)->delete();
            $landscapeDailyStatement->delete();
        });

        return $this->message('Statement deleted.');
    }

    /**
     * The day's wages, cash payments and materials of each site go out of the landscaping cash book: one cash-payment
     * voucher per site, named after the project. Saving the day again cancels the old vouchers and posts fresh ones.
     */
    private function postCashBook(LandscapeDailyStatement $st, int $userId): void
    {
        $books = app(\App\Services\AccountingEngine::class);
        $books->cancelBySource('landscape_daily', (string) $st->id);
        $account = app(\App\Services\ChartOfAccountsService::class)->systemAccount($st->company_id, 'landscape_cost');
        $day = $st->statement_date->format('d M Y');
        foreach ($st->sites ?? [] as $site) {
            $wages = round((float) ($site['workers_total'] ?? 0), 2);
            $cash = round((float) ($site['payments_total'] ?? 0), 2);
            $material = round((float) ($site['materials_total'] ?? 0), 2);
            $total = round($wages + $cash + $material, 2);
            if ($total <= 0) {
                continue;
            }
            $p = filled($site['project_id'] ?? null) ? LandscapeProject::query()->forCompany($st->company_id)->find($site['project_id']) : null;
            $who = $p ? trim("{$p->project_no} {$p->title}".($p->customer_name ? " ({$p->customer_name})" : '')) : ('Site '.($site['party_name'] ?: 'without a project'));
            $names = fn (string $key, string $amt) => collect($site[$key] ?? [])->filter(fn ($r) => (float) ($r[$amt] ?? 0) > 0)
                ->map(fn ($r) => trim((string) ($r['name'] ?? 'item')).' '.number_format((float) $r[$amt], 2))->implode(', ');
            $parts = array_filter([
                $wages > 0 ? 'wages ₹'.number_format($wages, 2).' ('.$names('workers', 'wage').')' : null,
                $cash > 0 ? 'cash payments ₹'.number_format($cash, 2).' ('.$names('payments', 'amount').')' : null,
                $material > 0 ? 'materials ₹'.number_format($material, 2).' ('.$names('materials', 'amount').')' : null,
            ]);
            $v = $books->post($st->company_id, [
                'voucher_type' => 'cash_payment', 'voucher_date' => $st->statement_date->toDateString(), 'amount' => $total,
                'counterpart_account_id' => $account->id,
                'narration' => "Landscape project {$who} — daily work {$day}: ".implode(', ', $parts),
                'source_type' => 'landscape_daily', 'source_id' => (string) $st->id,
            ], $userId);
            $v->forceFill(['location_id' => $st->location_id])->save();
        }
    }

    /** A site linked to a running project passes its cash payments and materials to that project's day-wise cost. */
    private function syncProjectCosts(LandscapeDailyStatement $st): void
    {
        LandscapeWorkEntry::where('statement_id', $st->id)->delete();
        foreach ($st->sites ?? [] as $site) {
            if (! filled($site['project_id'] ?? null)) {
                continue;
            }
            $p = LandscapeProject::query()->forCompany($st->company_id)->find($site['project_id']);
            if (! $p || ! in_array($p->status, ['approved', 'in_progress'], true)) {
                continue;
            }
            // Starting the daily work is simply entering the first day: an approved job becomes "in progress".
            if ($p->status === 'approved') {
                if (! $p->signed_at) {
                    throw \Illuminate\Validation\ValidationException::withMessages(['sites' => "Tick \"Customer signed the work order\" on {$p->project_no} before its work starts."]);
                }
                $p->update(['status' => 'in_progress', 'start_date' => $p->start_date ?: $st->statement_date->toDateString()]);
            }
            foreach ($site['workers'] ?? [] as $w) {
                if ((float) ($w['wage'] ?? 0) > 0) {
                    LandscapeWorkEntry::create([
                        'company_id' => $st->company_id, 'project_id' => $p->id, 'work_date' => $st->statement_date, 'type' => 'labour', 'category' => null,
                        'name' => $w['name'], 'qty' => 1, 'rate' => $w['wage'], 'amount' => $w['wage'],
                        'notes' => 'From daily work '.$st->statement_date->format('d M'), 'created_by' => $st->created_by, 'statement_id' => $st->id,
                    ]);
                }
            }
            foreach ([['payments', 'other'], ['materials', 'material']] as [$key, $cat]) {
                foreach ($site[$key] ?? [] as $l) {
                    if ((float) $l['amount'] <= 0) {
                        continue;
                    }
                    LandscapeWorkEntry::create([
                        'company_id' => $st->company_id, 'project_id' => $p->id, 'work_date' => $st->statement_date, 'type' => 'expense', 'category' => $cat,
                        'name' => $l['name'] ?: ($cat === 'material' ? 'Material' : 'Cash payment'), 'qty' => 1, 'rate' => $l['amount'], 'amount' => $l['amount'],
                        'notes' => 'From daily statement '.$st->statement_date->format('d M'), 'created_by' => $st->created_by, 'statement_id' => $st->id,
                    ]);
                }
            }
        }
    }

    private function syncedCount(LandscapeDailyStatement $st): int
    {
        return LandscapeWorkEntry::where('statement_id', $st->id)->count();
    }

    private function division(int|string $companyId, string $locationId): void
    {
        abort_unless(Location::forCompany($companyId)->where('is_landscape', true)->whereKey($locationId)->exists(), 422, 'Choose a branch that is a landscape division.');
    }

    /** @return array<string, mixed> */
    private function row(LandscapeDailyStatement $s): array
    {
        return [
            'id' => $s->id, 'date' => $s->statement_date->toDateString(), 'location_id' => $s->location_id, 'opening_balance' => (float) $s->opening_balance,
            'sites' => $s->sites ?? [], 'other_receipts' => $s->other_receipts ?? [], 'other_payments' => $s->other_payments ?? [],
            'total_receipts' => (float) $s->total_receipts, 'total_payments' => (float) $s->total_payments, 'closing_balance' => (float) $s->closing_balance, 'notes' => $s->notes,
        ];
    }

    private function companyId(Request $request): int|string
    {
        // HO works on whichever company owns the landscape branch it picked.
        if ($request->user()->is_super_admin && filled($request->input('location_id'))) {
            $owner = Location::query()->whereKey($request->input('location_id'))->value('company_id');
            if ($owner) {
                return $owner;
            }
        }

        return $request->attributes->get('company')->id;
    }

    private function allow(Request $request, string $permission): void
    {
        abort_unless($request->user()->is_super_admin || $request->user()->hasPermission($permission, $this->companyId($request)), 403);
    }
}
