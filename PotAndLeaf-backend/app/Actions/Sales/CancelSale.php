<?php

namespace App\Actions\Sales;

use App\Models\Customer;
use App\Models\Product;
use App\Models\Sale;
use App\Services\CommissionEngine;
use App\Services\InventoryService;
use App\Services\LocationStockService;
use App\Models\AdvanceOrder;
use App\Services\LoyaltyService;
use App\Services\PoolStockService;
use App\Services\ReceiptService;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class CancelSale
{
    public function __construct(
        private readonly InventoryService $inventory,
        private readonly LoyaltyService $loyalty,
        private readonly CommissionEngine $commissionEngine,
        private readonly ReceiptService $receipts,
        private readonly PoolStockService $pool,
        private readonly LocationStockService $locationStock,
    ) {}

    /**
     * @param  string|null  $paidAction  'refund' (money handed back by hand) or 'advance' (kept as the customer's
     *                                   advance). Needed when the sale had received money.
     */
    public function handle(Sale $sale, ?int $userId = null, ?string $paidAction = null, ?string $refundMode = null): Sale
    {
        return DB::transaction(function () use ($sale, $userId, $paidAction, $refundMode) {
            $paidBack = 0.0;
            if ($sale->isConfirmed()) {
                $paidBack = $this->receipts->moneyHeldForSale($sale);
                if ($paidBack > 0.004) {
                    if (! in_array($paidAction, ['refund', 'advance'], true)) {
                        throw ValidationException::withMessages(['paid_action' => sprintf('₹%.2f was already paid on this bill. Choose to give it back, or keep it as the customer\'s advance.', $paidBack)]);
                    }
                    if ($paidAction === 'advance' && ! $sale->customer_id) {
                        throw ValidationException::withMessages(['paid_action' => 'A walk-in bill has no customer to hold an advance for. Choose refund.']);
                    }
                }

                $sale->loadMissing('items');

                foreach ($sale->items as $item) {
                    if (! $item->product_id) {
                        continue;
                    }
                    $product = Product::forCompany($sale->company_id)->lockForUpdate()->find($item->product_id);
                    if (! $product) {
                        continue;
                    }
                    // Pooled set/unit products were sold out of the shared
                    // unit pool, so they must go back through the pool too;
                    // posting on the set product directly left its derived
                    // stock wrong.
                    if ($this->pool->isPooled($product)) {
                        $this->pool->restore(
                            $product, (float) $item->qty, 'sale-cancel', $sale->id, "Reversal of {$sale->sale_no}", $userId,
                        );

                        continue;
                    }
                    $this->inventory->post(
                        product: $product, direction: 'in', qty: (float) $item->qty,
                        unitCost: (float) $product->cost_price, referenceType: 'sale-cancel',
                        referenceId: $sale->id, note: "Reversal of {$sale->sale_no}", userId: $userId,
                        productBatchId: $item->product_batch_id,
                    );
                    $product->save();
                    $this->locationStock->adjust($sale->company_id, $sale->location_id, $product->id, 'in', (float) $item->qty);
                    if ($item->product_batch_id) {
                        $batch = \App\Models\ProductBatch::where('id', $item->product_batch_id)->lockForUpdate()->first();
                        if ($batch) {
                            $batch->increment('remaining_qty', (float) $item->qty);
                            if ($batch->status === 'depleted') $batch->update(['status' => 'active']);
                        }
                    } else {
                        // Sold without a scanned batch (taken oldest-first): refill those batches.
                        $this->inventory->restoreBatchesFifo($product->id, (float) $item->qty, $sale->location_id);
                    }
                }

                if ($sale->customer_id) {
                    $customer = Customer::forCompany($sale->company_id)->lockForUpdate()->find($sale->customer_id);
                    if ($customer) {
                        $due = max(0, (float) $sale->grand_total - (float) $sale->loyalty_discount);
                        if ($sale->payment_mode === 'credit') {
                            // Only what is STILL owed on this bill comes off: a return already took its share
                            // (the part not kept as advance) off "owes you", so it must not be taken twice.
                            $returned = (float) \App\Models\SalesReturn::query()->where('sale_id', $sale->id)->where('status', 'confirmed')
                                ->selectRaw('COALESCE(SUM(grand_total - COALESCE(advance_credit, 0)), 0) as s')->value('s');
                            $stillOwed = max(0.0, $due - (float) $sale->amount_paid - $returned);
                            $customer->outstanding = round((float) $customer->outstanding - $stillOwed, 2);
                            $customer->save();
                        }
                        $this->loyalty->reverseForSale($customer, $sale);
                    }
                }

                $this->receipts->voidForSale($sale, $paidBack > 0.004 ? $paidAction : 'refund');
                if ($paidBack > 0.004 && $paidAction === 'refund') {
                    // Money handed back: one refund record per way it was paid (cash / UPI / ...).
                    foreach ($this->receipts->moneyByModeForSale($sale) as $mode => $amount) {
                        app(\App\Services\ReturnRefundService::class)->refundCancelledSale($sale, (float) $amount, $refundMode ?: $mode, $userId);
                    }
                } else {
                    app(\App\Services\AccountingEngine::class)->cancelBySource('sale_payment', $sale->id);
                }
                $this->commissionEngine->reverseOnSaleCancel($sale);
            }

            // A cancelled sale made from a booking re-opens the booking, so it
            // can be fulfilled again or cancelled (which refunds its advance).
            AdvanceOrder::query()
                ->where('company_id', $sale->company_id)
                ->where('sale_id', $sale->id)
                ->where('status', 'fulfilled')
                ->update(['status' => 'booked', 'sale_id' => null]);

            $sale->update([
                'status'                   => 'cancelled',
                'cancel_requested_at'      => null,
                'cancel_reason'            => null,
                'cancel_requested_by'      => null,
                'cancel_rejection_reason'  => null,
                'cancel_paid_action'       => $paidBack > 0.004 ? $paidAction : null,
                'cancel_paid_amount'       => $paidBack > 0.004 ? $paidBack : 0,
            ]);

            return $sale->refresh();
        });
    }
}
