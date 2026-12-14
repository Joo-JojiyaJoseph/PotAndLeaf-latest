<?php

namespace App\Services;

use App\Models\AdvanceOrder;
use App\Models\Customer;
use App\Models\CustomerReceipt;
use App\Models\CustomerReceiptAllocation;
use App\Models\Sale;
use App\Services\AccountingEngine;
use Illuminate\Contracts\Pagination\LengthAwarePaginator;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;

class ReceiptService
{
    public function list(int|string|null $companyId, array $filters): LengthAwarePaginator
    {
        $perPage = min((int) ($filters['per_page'] ?? 20), 100);

        return CustomerReceipt::query()
            ->when($companyId !== null, fn ($q) => $q->forCompany($companyId))
            ->with(['customer:id,name', 'sale:id,sale_no', 'allocations.sale:id,sale_no'])
            ->when(filled($filters['customer_id'] ?? null), fn ($q) => $q->where('customer_id', $filters['customer_id']))
            ->when(filled($filters['mode'] ?? null), fn ($q) => $q->where('mode', $filters['mode']))
            ->listFilters($filters, 'receipt_date', ['receipt_no', 'reference'], ['customer' => 'name'])
            ->orderByDesc('receipt_date')
            ->orderByDesc('created_at')
            ->paginate($perPage)
            ->withQueryString();
    }

    /**
     * Record money received. A discount typed while collecting ("discount_amount") is kept as a companion
     * entry with mode "discount": it clears dues exactly like money would, but no cash or bank moves, and in
     * the accounts it is Dr Discount Allowed / Cr Accounts Receivable.
     */
    public function record(int|string $companyId, array $data, ?int $userId = null): CustomerReceipt
    {
        $discount = round(max(0.0, (float) ($data['discount_amount'] ?? 0)), 2);
        unset($data['discount_amount']);
        if ($discount <= 0.004 || (bool) ($data['is_advance'] ?? false)) {
            return $this->recordOne($companyId, $data, $userId);
        }

        return DB::transaction(function () use ($companyId, $data, $userId, $discount) {
            $main = $this->recordOne($companyId, $data, $userId);
            $this->recordDiscount($companyId, $main, $discount, $userId);

            return $main->refresh()->load(['customer:id,name', 'sale:id,sale_no', 'allocations']);
        });
    }

    /** What is still owed on a bill (after points and what was paid). */
    private function saleRoom(?string $saleId): float
    {
        $sale = $saleId ? Sale::find($saleId) : null;

        return $sale ? max(0.0, round((float) $sale->grand_total - (float) $sale->loyalty_discount - (float) $sale->amount_paid, 2)) : 0.0;
    }

    /** The discount settles the same bills (or the same on-account dues) the receipt went to. */
    private function recordDiscount(int|string $companyId, CustomerReceipt $main, float $discount, ?int $userId): void
    {
        $tooMuch = ValidationException::withMessages(['discount_amount' => 'The discount is more than what is still owed on these bills. Lower it.']);
        $base = [
            'customer_id'  => $main->customer_id,
            'receipt_date' => optional($main->receipt_date)->toDateString(),
            'mode'         => 'discount',
            'amount'       => $discount,
            'reference'    => 'Discount on '.$main->receipt_no,
            'notes'        => 'Discount while collecting '.$main->receipt_no,
            'discount_for_id' => $main->id,
        ];

        $picked = $main->allocations()->get();
        if ($picked->isNotEmpty()) {
            $left = $discount;
            $rows = [];
            foreach ($picked as $a) {
                $share = round(min($left, $this->saleRoom($a->sale_id)), 2);
                if ($share > 0) {
                    $rows[] = ['sale_id' => $a->sale_id, 'amount' => $share];
                    $left = round($left - $share, 2);
                }
                if ($left <= 0.004) {
                    break;
                }
            }
            if ($left > 0.005) {
                throw $tooMuch;
            }
            $base['allocations'] = $rows;
        } elseif ($main->sale_id) {
            if ($discount > $this->saleRoom($main->sale_id) + 0.005) {
                throw $tooMuch;
            }
            $base['sale_id'] = $main->sale_id;
        } else {
            $customer = Customer::query()->find($main->customer_id);
            if (! $customer || $discount > max(0.0, (float) $customer->outstanding) + 0.005) {
                throw $tooMuch;
            }
        }

        $this->recordOne($companyId, $base, $userId);
    }

    private function recordOne(int|string $companyId, array $data, ?int $userId = null): CustomerReceipt
    {
        $receipt = DB::transaction(function () use ($companyId, $data) {
            $isAdvance = (bool) ($data['is_advance'] ?? false);
            $allocations = array_values(array_filter(
                $data['allocations'] ?? [],
                fn ($row) => (float) ($row['amount'] ?? 0) > 0 && filled($row['sale_id'] ?? null),
            ));

            if ($isAdvance && ($allocations !== [] || filled($data['sale_id'] ?? null))) {
                throw ValidationException::withMessages([
                    'is_advance' => 'An advance cannot be allocated to an invoice in the same step. Record the advance, then apply it.',
                ]);
            }

            // Money taken against an invoice belongs to the branch of that invoice.
            $billId = $allocations !== [] ? ($allocations[0]['sale_id'] ?? null) : ($data['sale_id'] ?? null);
            $billBranch = ($billId && \App\Support\BranchScope::tableHasLocation('customer_receipts')) ? Sale::query()->whereKey($billId)->value('location_id') : null;

            $receipt = CustomerReceipt::create([
                'company_id'   => $companyId,
                ...($billBranch ? ['location_id' => $billBranch] : []),
                'customer_id'  => $data['customer_id'],
                'sale_id'      => $allocations === [] ? ($data['sale_id'] ?? null) : null,
                'receipt_no'   => $this->nextReceiptNo($companyId),
                'receipt_date' => $data['receipt_date'],
                'amount'       => $data['amount'],
                'mode'         => $data['mode'] ?? 'cash',
                'reference'    => $data['reference'] ?? null,
                'notes'        => $data['notes'] ?? null,
                'is_advance'   => $isAdvance,
                'discount_for_id' => $data['discount_for_id'] ?? null,
            ]);

            $customer = Customer::forCompany($companyId)->lockForUpdate()->find($data['customer_id']);
            if ($customer) {
                if ($isAdvance) {
                    $customer->advance_balance = (float) $customer->advance_balance + (float) $data['amount'];
                } else {
                    $allocated = 0.0;
                    foreach ($allocations as $row) {
                        $this->assertSaleForCustomer($companyId, $row['sale_id'], $data['customer_id']);
                        $receipt->allocations()->create([
                            'sale_id' => $row['sale_id'],
                            'amount'  => $row['amount'],
                        ]);
                        $this->syncSalePaid($row['sale_id']);
                        $allocated += (float) $row['amount'];
                    }

                    $remainder = round((float) $data['amount'] - $allocated, 2);
                    if ($remainder > 0.005 && $allocations !== []) {
                        $customer->advance_balance = (float) $customer->advance_balance + $remainder;
                    }

                    $againstOutstanding = $allocations !== [] ? $allocated : (float) $data['amount'];
                    $customer->outstanding = (float) $customer->outstanding - $againstOutstanding;
                }
                $customer->save();
            }

            if (! $isAdvance && $allocations === [] && ! empty($data['sale_id'])) {
                $this->syncSalePaid($data['sale_id']);
            }

            return $receipt->load(['customer:id,name', 'sale:id,sale_no', 'allocations']);
        });

        try {
            app(AccountingEngine::class)->postReceipt($receipt);
        } catch (\Throwable $e) {
            Log::warning('Receipt recorded but ledger post failed', [
                'receipt_id' => $receipt->id,
                'error' => $e->getMessage(),
            ]);
        }

        return $receipt;
    }

    /** Advance collected on booking — increases advance_balance, not AR. */
    public function recordAdvance(int|string $companyId, array $data, ?string $advanceOrderId = null, ?int $userId = null): CustomerReceipt
    {
        $receipt = DB::transaction(function () use ($companyId, $data, $advanceOrderId, $userId) {
            $receipt = CustomerReceipt::create([
                'company_id'       => $companyId,
                'customer_id'      => $data['customer_id'],
                'advance_order_id' => $advanceOrderId,
                'receipt_no'       => $this->nextReceiptNo($companyId),
                'receipt_date'     => $data['receipt_date'],
                'amount'           => $data['amount'],
                'mode'             => $data['mode'] ?? 'cash',
                'reference'        => $data['reference'] ?? null,
                'notes'            => $data['notes'] ?? 'Advance on booking',
                'created_by'       => $userId,
                'is_advance'       => true,
            ]);

            $customer = Customer::forCompany($companyId)->lockForUpdate()->find($data['customer_id']);
            if ($customer) {
                $customer->advance_balance = (float) $customer->advance_balance + (float) $data['amount'];
                $customer->save();
            }

            return $receipt->load(['customer:id,name']);
        });

        try {
            app(AccountingEngine::class)->postReceipt($receipt);
        } catch (\Throwable $e) {
            Log::warning('Advance receipt recorded but ledger post failed', [
                'receipt_id' => $receipt->id,
                'error' => $e->getMessage(),
            ]);
        }

        return $receipt;
    }

    public function voidAdvanceOrder(string $advanceOrderId): void
    {
        $receipts = CustomerReceipt::query()->where('advance_order_id', $advanceOrderId)->get();
        foreach ($receipts as $receipt) {
            DB::transaction(function () use ($receipt) {
                $customer = Customer::forCompany($receipt->company_id)->lockForUpdate()->find($receipt->customer_id);
                if ($customer) {
                    $customer->advance_balance = max(0, (float) $customer->advance_balance - (float) $receipt->amount);
                    $customer->save();
                }
                app(AccountingEngine::class)->cancelBySource('customer_receipt', $receipt->id);
                $receipt->delete();
            });
        }
    }

    /** POS confirm: record tender without adjusting outstanding (cash/upi/card sales never raised AR). */
    public function recordFromConfirmedSale(Sale $sale, ?int $userId = null): ?CustomerReceipt
    {
        if (! $sale->customer_id || (float) $sale->amount_paid <= 0) {
            return null;
        }

        if ($sale->payment_mode === 'credit' && (float) $sale->amount_paid <= 0) {
            return null;
        }

        if (CustomerReceipt::where('sale_id', $sale->id)->exists()) {
            return null;
        }

        $mode = in_array($sale->payment_mode, ['cash', 'card', 'upi', 'cheque', 'bank'], true)
            ? $sale->payment_mode
            : 'cash';

        $receipt = CustomerReceipt::create([
            'company_id'   => $sale->company_id,
            ...($sale->location_id && \App\Support\BranchScope::tableHasLocation('customer_receipts') ? ['location_id' => $sale->location_id] : []),
            'customer_id'  => $sale->customer_id,
            'sale_id'      => $sale->id,
            'receipt_no'   => $this->nextReceiptNo($sale->company_id),
            'receipt_date' => $sale->sale_date?->toDateString() ?? now()->toDateString(),
            'amount'       => $sale->amount_paid,
            'mode'         => $mode,
            'notes'        => "Receipt for sale {$sale->sale_no}",
            'created_by'   => $userId,
        ]);
        try {
            app(AccountingEngine::class)->postReceipt($receipt);
        } catch (\Throwable $e) {
            Log::warning('POS receipt recorded but ledger post failed', [
                'receipt_id' => $receipt->id,
                'error' => $e->getMessage(),
            ]);
        }

        return $receipt;
    }

    /**
     * A sale created by fulfilling an advance order already counts the
     * booking advance as paid (amount_paid). On confirm, move that advance
     * out of the customer's advance balance and link its receipts to the
     * sale, so the same money cannot be applied to another invoice and no
     * second (cash) receipt is created for it. Returns the amount consumed.
     */
    public function consumeAdvanceOrderAdvance(Sale $sale): float
    {
        if (! $sale->customer_id) {
            return 0.0;
        }

        $order = AdvanceOrder::query()
            ->where('company_id', $sale->company_id)
            ->where('sale_id', $sale->id)
            ->first();
        if (! $order) {
            return 0.0;
        }

        $receipts = CustomerReceipt::query()
            ->where('advance_order_id', $order->id)
            ->whereNull('sale_id')
            ->lockForUpdate()
            ->get();
        $total = round((float) $receipts->sum('amount'), 2);
        if ($total <= 0) {
            return 0.0;
        }

        $customer = Customer::forCompany($sale->company_id)->lockForUpdate()->find($sale->customer_id);
        if ($customer) {
            $customer->advance_balance = max(0, round((float) $customer->advance_balance - $total, 2));
            $customer->save();
        }

        CustomerReceipt::query()->whereIn('id', $receipts->pluck('id'))->update(['sale_id' => $sale->id]);

        return $total;
    }

    /** Remove auto receipts from a cancelled sale without reversing outstanding (none was adjusted). */
    /** Money actually received (cash / bank) on a sale: its receipts, or the amount paid at the counter for a walk-in. */
    public function moneyHeldForSale(Sale $sale): float
    {
        if (! $sale->customer_id) {
            return $sale->payment_mode === 'credit' ? 0.0 : round((float) $sale->amount_paid, 2);
        }

        $direct = (float) CustomerReceipt::query()->where('sale_id', $sale->id)
            ->where(fn ($q) => $q->whereNull('is_advance')->orWhere('is_advance', false))
            ->where(fn ($q) => $q->whereNull('applied_from_advance')->orWhere('applied_from_advance', false))
            ->whereNull('advance_order_id')->where('mode', '!=', 'discount')->sum('amount');

        return round($direct + array_sum($this->allocatedMoneyByMode($sale)), 2);
    }

    /**
     * Money that reached this bill through "allocate a receipt to invoices": [mode => amount].
     * Such a receipt carries no sale_id of its own, so it is found through its allocation rows.
     */
    private function allocatedMoneyByMode(Sale $sale): array
    {
        $out = [];
        $rows = \App\Models\CustomerReceiptAllocation::query()->where('sale_id', $sale->id)->with('receipt')->get();
        foreach ($rows as $row) {
            $r = $row->receipt;
            if (! $r || $r->is_advance || $r->applied_from_advance || $r->advance_order_id || $r->mode === 'discount') {
                continue;
            }
            $out[(string) $r->mode] = round(($out[(string) $r->mode] ?? 0) + (float) $row->amount, 2);
        }

        return $out;
    }

    /** Money received on a sale by mode, e.g. ['cash' => 100.0]; used to record what is handed back on cancel. */
    public function moneyByModeForSale(Sale $sale): array
    {
        if (! $sale->customer_id) {
            $held = $this->moneyHeldForSale($sale);

            return $held > 0 ? [(string) ($sale->payment_mode ?: 'cash') => $held] : [];
        }
        $out = [];
        foreach (CustomerReceipt::query()->where('sale_id', $sale->id)
            ->where(fn ($q) => $q->whereNull('is_advance')->orWhere('is_advance', false))
            ->where(fn ($q) => $q->whereNull('applied_from_advance')->orWhere('applied_from_advance', false))
            ->whereNull('advance_order_id')->where('mode', '!=', 'discount')->get() as $r) {
            $out[(string) $r->mode] = round(($out[(string) $r->mode] ?? 0) + (float) $r->amount, 2);
        }
        foreach ($this->allocatedMoneyByMode($sale) as $mode => $amount) {
            $out[$mode] = round(($out[$mode] ?? 0) + $amount, 2);
        }

        return $out;
    }

    /**
     * $paidAction: 'advance' keeps the money received as the customer's advance (the receipts stay in the cash /
     * bank book and become advance receipts); 'refund' removes them, as the money is handed back.
     */
    public function voidForSale(Sale $sale, string $paidAction = 'refund'): void
    {
        // Booking advances used on this sale go back to the customer's
        // advance balance instead of being deleted with the sale.
        $advanceReceipts = CustomerReceipt::query()
            ->where('sale_id', $sale->id)
            ->whereNotNull('advance_order_id')
            ->get();
        if ($advanceReceipts->isNotEmpty()) {
            $customer = Customer::forCompany($sale->company_id)->lockForUpdate()->find($sale->customer_id);
            if ($customer) {
                $customer->advance_balance = round((float) $customer->advance_balance + (float) $advanceReceipts->sum('amount'), 2);
                $customer->save();
            }
            CustomerReceipt::query()->whereIn('id', $advanceReceipts->pluck('id'))->update(['sale_id' => null]);
        }

        $receipts = CustomerReceipt::query()->where('sale_id', $sale->id)->get();
        foreach ($receipts as $receipt) {
            // Advance that had been applied to this bill goes back to the customer's advance.
            if ($receipt->applied_from_advance && $sale->customer_id) {
                $customer = Customer::forCompany($sale->company_id)->lockForUpdate()->find($sale->customer_id);
                if ($customer) {
                    $customer->advance_balance = round((float) $customer->advance_balance + (float) $receipt->amount, 2);
                    $customer->save();
                }
            }
            $isCashReceipt = ! $receipt->applied_from_advance && $receipt->mode !== 'discount' && ! $receipt->is_advance;
            if ($paidAction === 'advance' && $sale->customer_id && $isCashReceipt) {
                $customer = Customer::forCompany($sale->company_id)->lockForUpdate()->find($sale->customer_id);
                $receipt->update([
                    'sale_id'    => null,
                    'is_advance' => true,
                    'notes'      => trim(($receipt->notes ? $receipt->notes.' · ' : '').'Kept as advance — '.$sale->sale_no.' cancelled'),
                ]);
                if ($customer) {
                    $customer->advance_balance = round((float) $customer->advance_balance + (float) $receipt->amount, 2);
                    $customer->save();
                }
                // Re-post so the entry credits the customer's advance, not their receivable.
                app(AccountingEngine::class)->cancelBySource('customer_receipt', $receipt->id);
                app(AccountingEngine::class)->postReceipt($receipt->fresh());

                continue;
            }
            // Refunded by hand: the receipt stays as history; the refund record cancels it out in the books.
            if ($paidAction === 'refund' && $isCashReceipt) {
                continue;
            }
            app(AccountingEngine::class)->cancelBySource('customer_receipt', $receipt->id);
            $receipt->delete();
        }

        // Money that came in through "allocate receipt to invoices".
        if ($paidAction === 'advance' && $sale->customer_id) {
            foreach (\App\Models\CustomerReceiptAllocation::query()->where('sale_id', $sale->id)->with('receipt')->get() as $row) {
                $r = $row->receipt;
                if (! $r || $r->is_advance || $r->applied_from_advance || $r->advance_order_id || $r->mode === 'discount') {
                    continue;
                }
                $customer = Customer::forCompany($sale->company_id)->lockForUpdate()->find($sale->customer_id);
                if ($customer) {
                    $customer->advance_balance = round((float) $customer->advance_balance + (float) $row->amount, 2);
                    $customer->save();
                }
                $wholeReceipt = $r->allocations()->count() === 1 && abs((float) $r->amount - (float) $row->amount) < 0.005;
                $row->delete();
                if ($wholeReceipt) {
                    // The whole receipt was for this bill: it becomes an advance receipt in the books.
                    $r->update(['is_advance' => true, 'notes' => trim(($r->notes ? $r->notes.' · ' : '').'Kept as advance — '.$sale->sale_no.' cancelled')]);
                    app(AccountingEngine::class)->cancelBySource('customer_receipt', $r->id);
                    app(AccountingEngine::class)->postReceipt($r->fresh());
                }
            }
        }
    }

    /**
     * Apply existing customer advance to a confirmed invoice.
     * Does not create a cash/bank movement — cash already landed when the advance was received.
     */
    public function applyAdvance(int|string $companyId, array $data, ?int $userId = null): CustomerReceipt
    {
        return DB::transaction(function () use ($companyId, $data) {
            $amount = (float) $data['amount'];
            $customer = Customer::forCompany($companyId)->lockForUpdate()->find($data['customer_id']);
            if (! $customer) {
                throw ValidationException::withMessages(['customer_id' => 'Customer not found.']);
            }

            $advance = (float) $customer->advance_balance;
            if ($amount > $advance + 1e-6) {
                throw ValidationException::withMessages([
                    'amount' => "Amount cannot exceed available advance ({$advance}).",
                ]);
            }

            $sale = Sale::forCompany($companyId)->lockForUpdate()->find($data['sale_id']);
            if (! $sale || $sale->status !== 'confirmed') {
                throw ValidationException::withMessages(['sale_id' => 'Advance can only be applied to a confirmed invoice.']);
            }
            if ((string) $sale->customer_id !== (string) $customer->id) {
                throw ValidationException::withMessages(['sale_id' => 'Invoice does not belong to the selected customer.']);
            }

            $invoice = round(max(0, (float) $sale->grand_total - (float) $sale->loyalty_discount), 2);
            $already = (float) CustomerReceipt::query()->where('sale_id', $sale->id)->sum('amount')
                + (float) CustomerReceiptAllocation::query()->where('sale_id', $sale->id)->sum('amount');
            if ($already <= 0.005) {
                $already = (float) $sale->amount_paid;
            }
            $balance = round($invoice - $already, 2);
            if ($amount > $balance + 1e-6) {
                throw ValidationException::withMessages([
                    'amount' => "Amount cannot exceed the remaining invoice balance ({$balance}).",
                ]);
            }

            $receipt = CustomerReceipt::create([
                'company_id'           => $companyId,
                'customer_id'          => $customer->id,
                'sale_id'              => $sale->id,
                'receipt_no'           => $this->nextReceiptNo($companyId),
                'receipt_date'         => now()->toDateString(),
                'amount'               => $amount,
                'mode'                 => 'cash',
                'notes'                => 'Advance applied to '.$sale->sale_no,
                'applied_from_advance' => true,
            ]);

            $customer->advance_balance = $advance - $amount;
            $customer->outstanding = (float) $customer->outstanding - $amount;
            $customer->save();

            $this->syncSalePaid($sale->id);

            return $receipt->load(['customer:id,name', 'sale:id,sale_no']);
        });
    }

    public function delete(CustomerReceipt $receipt): void
    {
        DB::transaction(function () use ($receipt) {
            // A discount given with this receipt goes with it.
            foreach (CustomerReceipt::query()->where('discount_for_id', $receipt->id)->get() as $discountEntry) {
                $this->delete($discountEntry);
            }

            $customer = Customer::forCompany($receipt->company_id)->lockForUpdate()->find($receipt->customer_id);
            $saleIds = $receipt->allocations()->pluck('sale_id')->all();
            if ($receipt->sale_id) {
                $saleIds[] = $receipt->sale_id;
            }

            if ($customer) {
                if ($receipt->applied_from_advance) {
                    $customer->advance_balance = (float) $customer->advance_balance + (float) $receipt->amount;
                    $customer->outstanding = (float) $customer->outstanding + (float) $receipt->amount;
                } elseif ($receipt->advance_order_id && $receipt->sale_id) {
                    // A booking advance already used on a confirmed sale: the
                    // money now pays that sale, so removing it re-opens the debt.
                    $customer->outstanding = (float) $customer->outstanding + (float) $receipt->amount;
                } elseif ($receipt->is_advance || $receipt->advance_order_id) {
                    $customer->advance_balance = max(0, (float) $customer->advance_balance - (float) $receipt->amount);
                } else {
                    $allocated = (float) $receipt->allocations()->sum('amount');
                    $againstOutstanding = $allocated > 0.005 ? $allocated : (float) $receipt->amount;
                    $remainder = round((float) $receipt->amount - $againstOutstanding, 2);
                    $customer->outstanding = (float) $customer->outstanding + $againstOutstanding;
                    if ($remainder > 0.005) {
                        $customer->advance_balance = max(0, (float) $customer->advance_balance - $remainder);
                    }
                }
                $customer->save();
            }

            app(AccountingEngine::class)->cancelBySource('customer_receipt', $receipt->id);
            $receipt->allocations()->delete();
            $receipt->delete();

            foreach (array_unique($saleIds) as $saleId) {
                $this->syncSalePaid($saleId);
            }
        });
    }

    /** Confirmed sales that carry a credit balance, with received / balance / status. */
    public function receivables(int|string|null $companyId, ?string $customerId = null): array
    {
        return Sale::query()
            ->when($companyId !== null, fn ($q) => $q->forCompany($companyId))
            ->where('status', 'confirmed')
            ->whereNotNull('customer_id')
            ->when($customerId, fn ($q) => $q->where('customer_id', $customerId))
            ->with('customer:id,name,credit_days,advance_balance,outstanding')
            ->withSum('customerReceipts as received_sum', 'amount')
            ->withSum('receiptAllocations as allocated_sum', 'amount')
            ->orderByDesc('sale_date')
            ->get()
            ->map(function (Sale $s) {
                $invoice = round(max(0, (float) $s->grand_total - (float) $s->loyalty_discount), 2);
                $received = (float) ($s->received_sum ?? 0) + (float) ($s->allocated_sum ?? 0);
                // Legacy sales recorded tender only on amount_paid (no receipt row).
                if ($received <= 0.005) {
                    $received = (float) $s->amount_paid;
                }
                $balance = round($invoice - $received, 2);
                $due = $s->sale_date?->copy()->addDays((int) ($s->customer->credit_days ?? 0));

                return [
                    'id'               => $s->id,
                    'sale_no'          => $s->sale_no,
                    'company_id'       => $s->company_id,
                    'customer_id'      => $s->customer_id,
                    'customer_name'    => $s->customer?->name,
                    'advance_balance'  => round((float) ($s->customer?->advance_balance ?? 0), 2),
                    'outstanding'      => round((float) ($s->customer?->outstanding ?? 0), 2),
                    'invoice_total'    => $invoice,
                    'credit_amount' => $invoice,
                    'received'      => round($received, 2),
                    'balance'       => $balance,
                    'status'        => $balance <= 0.005 ? 'paid' : ($received <= 0.005 ? 'unpaid' : 'partial'),
                    'due_date'      => $due?->toDateString(),
                ];
            })
            ->filter(fn ($r) => $r['balance'] > 0.005)
            ->values()
            ->all();
    }

    /**
     * The customer's "Outstanding (from before)" still unpaid. Money received
     * "On account" (no bill picked, not an advance) pays this old amount first.
     * Example: entered 5,000, received 2,000 on account → 3,000 left.
     */
    public function openingLeft(Customer $customer): float
    {
        $opening = round((float) $customer->opening_balance, 2);
        if ($opening <= 0.005) {
            return max(0, $opening);
        }
        $onAccount = (float) CustomerReceipt::query()
            ->where('customer_id', $customer->id)
            ->where('is_advance', false)
            ->whereNull('sale_id')
            ->whereDoesntHave('allocations')
            ->sum('amount');

        return round(max(0, min($opening - $onAccount, (float) $customer->outstanding)), 2);
    }

    private function nextReceiptNo(int|string $companyId): string
    {
        return \App\Support\Numbering\DocumentNumber::next(CustomerReceipt::query()->where('company_id', $companyId), 'receipt_no', 'RCP-', 6);
    }

    private function syncSalePaid(string $saleId): void
    {
        $sale = Sale::lockForUpdate()->find($saleId);
        if (! $sale) {
            return;
        }

        $paid = (float) CustomerReceipt::query()
            ->where('sale_id', $saleId)
            ->sum('amount');
        $paid += (float) CustomerReceiptAllocation::query()
            ->where('sale_id', $saleId)
            ->sum('amount');

        $sale->amount_paid = round($paid, 2);
        $sale->save();
    }

    private function assertSaleForCustomer(int|string $companyId, string $saleId, string $customerId): void
    {
        $sale = Sale::forCompany($companyId)->find($saleId);
        if (! $sale || (string) $sale->customer_id !== (string) $customerId) {
            throw ValidationException::withMessages(['allocations' => 'Allocation invoice does not belong to the customer.']);
        }
    }
}
