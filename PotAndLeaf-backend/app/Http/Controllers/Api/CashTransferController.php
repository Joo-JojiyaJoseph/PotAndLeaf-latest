<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AccountingTransaction;
use App\Models\Location;
use App\Services\AccountingEngine;
use App\Support\Api\ApiResponse;
use App\Support\BranchScope;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/** Cash sent from one branch / godown to another. Each side shows in its own Cash Book. */
class CashTransferController extends Controller
{
    use ApiResponse, \App\Support\Api\ResolvesFilterCompany;

    public function __construct(private readonly AccountingEngine $engine) {}

    public function index(Request $request): JsonResponse
    {
        $this->allow($request, 'accounts.view');
        $companyId = $this->company($request)->id;
        $mine = BranchScope::id();

        $rows = AccountingTransaction::query()->where('company_id', $companyId)->where('source_type', 'cash_transfer')
            ->with('location:id,name')->orderByDesc('voucher_date')->orderByDesc('created_at')->get()->groupBy('source_id');

        $out = $rows->map(function ($g, $id) {
            $from = $g->firstWhere('voucher_type', 'cash_payment');
            $to = $g->firstWhere('voucher_type', 'cash_receipt');
            $amount = (float) ($from?->entries()->sum('debit') ?? 0);

            return [
                'id' => (string) $id, 'date' => optional($from?->voucher_date)->toDateString(), 'amount' => $amount,
                'from_location_id' => $from?->location_id, 'from' => $from?->location?->name,
                'to_location_id' => $to?->location_id, 'to' => $to?->location?->name,
                'narration' => $from?->narration, 'status' => $from?->status === 'cancelled' ? 'cancelled' : 'done',
                'voucher_no' => $from?->voucher_no.' / '.$to?->voucher_no,
            ];
        })->values();

        // A branch user sees only the transfers that touch their own branch.
        if ($mine) {
            $out = $out->filter(fn ($r) => $r['from_location_id'] === $mine || $r['to_location_id'] === $mine)->values();
        }

        return $this->ok($out);
    }

    public function store(Request $request): JsonResponse
    {
        $this->allow($request, 'accounts.create');
        $company = $this->company($request);
        $data = $request->validate([
            'from_location_id' => ['required', 'uuid'],
            'to_location_id' => ['required', 'uuid', 'different:from_location_id'],
            'amount' => ['required', 'numeric', 'gt:0'],
            'transfer_date' => ['required', 'date'],
            'narration' => ['nullable', 'string', 'max:500'],
        ]);

        $found = Location::forCompany($company->id)->whereIn('id', [$data['from_location_id'], $data['to_location_id']])->where('is_active', true)->count();
        if ($found !== 2) {
            throw ValidationException::withMessages(['to_location_id' => 'Choose two active branches or godowns of this company.']);
        }
        // Branch staff can send cash only from their own branch.
        if (($mine = BranchScope::id()) && $data['from_location_id'] !== $mine) {
            throw ValidationException::withMessages(['from_location_id' => 'You can send cash only from your own branch.']);
        }

        $group = $this->engine->transferCash($company->id, $data['from_location_id'], $data['to_location_id'], (float) $data['amount'], $data['transfer_date'], $data['narration'] ?? null, $request->user()?->id);

        return $this->created(['id' => $group], 'Cash transfer recorded in both cash books.');
    }

    public function destroy(Request $request, string $group): JsonResponse
    {
        $this->allow($request, 'accounts.delete');
        $companyId = $this->company($request)->id;
        $rows = AccountingTransaction::query()->where('company_id', $companyId)->where('source_type', 'cash_transfer')->where('source_id', $group)->get();
        abort_if($rows->isEmpty(), 404);
        if (($mine = BranchScope::id()) && ! $rows->contains(fn ($r) => $r->location_id === $mine)) {
            abort(403, 'This transfer is not for your branch.');
        }
        $this->engine->cancelBySource('cash_transfer', $group);

        return $this->message('Cash transfer cancelled in both cash books.');
    }

    private function allow(Request $request, string $permission): void
    {
        abort_unless($request->user()->hasPermission($permission, $this->company($request)->id), 403);
    }
}
