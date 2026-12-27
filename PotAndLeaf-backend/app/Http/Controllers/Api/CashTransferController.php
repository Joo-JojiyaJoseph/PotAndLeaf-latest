<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AccountingTransaction;
use App\Models\CashTransferRequest;
use App\Models\Company;
use App\Models\Location;
use App\Services\AccountingEngine;
use App\Support\Api\ApiResponse;
use App\Support\BranchScope;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/** Cash sent from one branch / godown to another. Each side shows in its own Cash Book. */
class CashTransferController extends Controller
{
    use ApiResponse, \App\Support\Api\ResolvesFilterCompany;

    public function __construct(private readonly AccountingEngine $engine) {}

    public function index(Request $request): JsonResponse
    {
        $this->allow($request, 'accounts.view');
        $companyId = $request->user()->is_super_admin ? $this->listCompanyId($request) : $this->company($request)->id;
        $mine = BranchScope::id();

        $rows = AccountingTransaction::query()->when($companyId !== null, fn ($q) => $q->where('company_id', $companyId))->where('source_type', 'cash_transfer')
            ->with('location:id,name')->orderByDesc('voucher_date')->orderByDesc('created_at')->get()->groupBy('source_id');
        $requests = CashTransferRequest::query()->when($companyId !== null, fn ($q) => $q->where('company_id', $companyId))->get()->keyBy('group_id');
        $names = Location::query()->pluck('name', 'id');

        $out = $rows->map(function ($g, $id) use ($requests, $names, $mine, $request) {
            $from = $g->firstWhere('voucher_type', 'cash_payment');
            $to = $g->firstWhere('voucher_type', 'cash_receipt');
            $req = $requests->get($id);
            $amount = (float) ($from?->entries()->sum('debit') ?? $req?->amount ?? 0);
            $toId = $to?->location_id ?? $req?->to_location_id;
            $status = match (true) {
                $req && $req->status === 'rejected' => 'rejected',
                $from?->status === 'cancelled' => 'cancelled',
                $req && $req->status === 'pending' => 'pending',
                default => 'done',
            };
            $mayDecide = $status === 'pending' && ($request->user()->is_super_admin || ($mine ? $mine === $toId : true));

            return [
                'id' => (string) $id, 'date' => optional($from?->voucher_date)->toDateString(), 'amount' => $amount,
                'from_location_id' => $from?->location_id, 'from' => $from?->location?->name,
                'to_location_id' => $toId, 'to' => $to?->location?->name ?? ($names[$toId] ?? null),
                'narration' => $from?->narration, 'status' => $status, 'purpose' => $req?->purpose ?? 'general',
                'can_accept' => $mayDecide, 'decision_note' => $req?->decision_note,
                'voucher_no' => $from?->voucher_no.' / '.($to?->voucher_no ?? 'waiting'),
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
        $company = $this->company($request);
        $data = $request->validate([
            'from_location_id' => ['required', 'uuid'],
            'to_location_id' => ['required', 'uuid', 'different:from_location_id'],
            'amount' => ['required', 'numeric', 'gt:0'],
            'transfer_date' => ['required', 'date'],
            'narration' => ['nullable', 'string', 'max:500'],
            // true: the cash stays "on the way" until the receiving branch accepts it.
            'needs_acceptance' => ['nullable', 'boolean'],
            'purpose' => ['nullable', Rule::in(['general', 'petty_cash'])],
        ]);
        // Head office may send between the branches of any company, whichever company is selected at the top.
        if ($request->user()->is_super_admin) {
            $owner = Location::query()->whereKey($data['from_location_id'])->value('company_id');
            if ($owner) {
                $company = Company::query()->findOrFail($owner);
            }
        }
        abort_unless($request->user()->hasPermission('accounts.create', $company->id), 403);

        $found = Location::forCompany($company->id)->whereIn('id', [$data['from_location_id'], $data['to_location_id']])->where('is_active', true)->count();
        if ($found !== 2) {
            throw ValidationException::withMessages(['to_location_id' => 'Choose two active branches or godowns of the same company.']);
        }
        // Branch staff can send cash only from their own branch.
        if (($mine = BranchScope::id()) && $data['from_location_id'] !== $mine) {
            throw ValidationException::withMessages(['from_location_id' => 'You can send cash only from your own branch.']);
        }
        $note = $data['narration'] ?? null;
        if (($data['purpose'] ?? 'general') === 'petty_cash') {
            $note = trim('Petty cash for expenses'.($note ? ' · '.$note : ''));
        }

        if ($request->boolean('needs_acceptance')) {
            $group = $this->engine->sendCashForAcceptance($company->id, $data['from_location_id'], $data['to_location_id'], (float) $data['amount'], $data['transfer_date'], $note, $request->user()?->id);
            CashTransferRequest::create([
                'company_id' => $company->id, 'group_id' => $group, 'from_location_id' => $data['from_location_id'], 'to_location_id' => $data['to_location_id'],
                'amount' => round((float) $data['amount'], 2), 'transfer_date' => $data['transfer_date'], 'purpose' => $data['purpose'] ?? 'general', 'narration' => $note,
                'status' => 'pending', 'requested_by' => $request->user()?->id,
            ]);

            return $this->created(['id' => $group], 'Cash sent. It enters the receiving branch\'s cash book when that branch accepts it.');
        }
        $group = $this->engine->transferCash($company->id, $data['from_location_id'], $data['to_location_id'], (float) $data['amount'], $data['transfer_date'], $note, $request->user()?->id);

        return $this->created(['id' => $group], 'Cash transfer recorded in both cash books.');
    }

    /** The receiving branch accepts the cash; it now enters that branch's cash book. */
    public function accept(Request $request, string $group): JsonResponse
    {
        $req = $this->pending($request, $group);
        $this->engine->receiveCashTransfer($req->company_id, $group, $req->from_location_id, $req->to_location_id, (float) $req->amount, now()->toDateString(), $req->narration, $request->user()?->id);
        $req->update(['status' => 'accepted', 'decided_by' => $request->user()?->id, 'decided_at' => now()]);

        return $this->message('Cash accepted and added to your cash book.');
    }

    /** The receiving branch refuses it; the cash goes back to the sender's cash book. */
    public function reject(Request $request, string $group): JsonResponse
    {
        $req = $this->pending($request, $group);
        $data = $request->validate(['reason' => ['nullable', 'string', 'max:300']]);
        $this->engine->cancelBySource('cash_transfer', $group);
        $req->update(['status' => 'rejected', 'decided_by' => $request->user()?->id, 'decided_at' => now(), 'decision_note' => $data['reason'] ?? null]);

        return $this->message('Cash refused. It is back in the sender\'s cash book.');
    }

    private function pending(Request $request, string $group): CashTransferRequest
    {
        $req = CashTransferRequest::query()->where('group_id', $group)->firstOrFail();
        abort_unless($request->user()->is_super_admin || $request->user()->hasPermission('accounts.view', $req->company_id), 403);
        if ($req->status !== 'pending') {
            throw ValidationException::withMessages(['status' => 'This cash was already '.$req->status.'.']);
        }
        if (! $request->user()->is_super_admin && ($mine = BranchScope::id()) && $mine !== $req->to_location_id) {
            abort(403, 'Only the receiving branch can accept or refuse this cash.');
        }

        return $req;
    }

    public function destroy(Request $request, string $group): JsonResponse
    {
        $rows = AccountingTransaction::query()->where('source_type', 'cash_transfer')->where('source_id', $group)
            ->when(! $request->user()->is_super_admin, fn ($q) => $q->where('company_id', $this->company($request)->id))->get();
        abort_if($rows->isEmpty(), 404);
        abort_unless($request->user()->hasPermission('accounts.delete', $rows->first()->company_id), 403);
        if (($mine = BranchScope::id()) && ! $rows->contains(fn ($r) => $r->location_id === $mine)) {
            abort(403, 'This transfer is not for your branch.');
        }
        $req = CashTransferRequest::query()->where('group_id', $group)->first();
        if ($req && $req->status === 'rejected') {
            throw ValidationException::withMessages(['status' => 'This cash was refused and is already back with the sender.']);
        }
        $this->engine->cancelBySource('cash_transfer', $group);
        $req?->update(['status' => 'cancelled']);

        return $this->message('Cash transfer cancelled in both cash books.');
    }

    private function allow(Request $request, string $permission): void
    {
        abort_unless($request->user()->hasPermission($permission, $this->company($request)->id), 403);
    }
}
