<?php

namespace App\Actions\PurchaseReturns;

use App\Models\Purchase;
use App\Models\PurchaseReturn;
use App\Repositories\Contracts\PurchaseReturnRepositoryInterface;
use App\Support\Purchasing\PurchaseCalculator;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Builds a draft return against a confirmed purchase. Rates, GST and product
 * details are pulled from the original purchase lines (not the client) so the
 * debit note always mirrors what was actually bought; only the return quantity
 * is user-supplied, and it's capped at the still-returnable amount.
 */
class CreatePurchaseReturn
{
    public function __construct(
        private readonly PurchaseReturnRepositoryInterface $returns,
        private readonly PurchaseCalculator $calculator,
    ) {}

    /** @param array<string,mixed> $data */
    public function handle(int|string $companyId, array $data, ?int $userId = null): PurchaseReturn
    {
        $purchase = Purchase::forCompany($companyId)->with('items')->find($data['purchase_id']);

        if (! $purchase || ! $purchase->isConfirmed()) {
            throw ValidationException::withMessages([
                'purchase_id' => 'You can only return against a confirmed purchase.',
            ]);
        }

        $itemsById = $purchase->items->keyBy('id');
        $alreadyReturned = $this->returns->returnedQtyByPurchaseItem($purchase->id);

        $calcInput = [];
        $meta = [];
        foreach ($data['items'] as $row) {
            $orig = $itemsById->get($row['purchase_item_id']);
            if (! $orig) {
                throw ValidationException::withMessages([
                    'items' => 'A line does not belong to the selected purchase.',
                ]);
            }

            $remaining = (float) $orig->qty - (float) ($alreadyReturned[$orig->id] ?? 0);
            $qty = (float) $row['qty'];
            if ($qty > $remaining + 1e-6) {
                throw ValidationException::withMessages([
                    'items' => "Cannot return more than {$remaining} of {$orig->product_name}.",
                ]);
            }

            $productId = $orig->product_id;
            $batchId = null;
            $damageId = $row['damage_entry_id'] ?? null;
            $damage = null;

            if ($damageId) {
                $damage = \App\Models\DamageEntry::forCompany($companyId)->lockForUpdate()->find($damageId);
                if (! $damage || (string) $damage->product_id !== (string) $orig->product_id) {
                    throw ValidationException::withMessages([
                        'items' => "Select a damage record that belongs to {$orig->product_name}.",
                    ]);
                }
                $draftReserved = (float) \App\Models\PurchaseReturnItem::query()
                    ->where('damage_entry_id', $damage->id)
                    ->whereHas('purchaseReturn', fn ($q) => $q->where('status', 'draft'))
                    ->sum('qty');
                $eligible = round($damage->eligibleReturnQty() - $draftReserved, 3);
                if ($qty > $eligible + 1e-6) {
                    throw ValidationException::withMessages([
                        'items' => "Only {$eligible} damaged units of {$orig->product_name} can still be returned.",
                    ]);
                }
                $batchId = $damage->product_batch_id;
                $productId = $damage->product_id;
            } elseif (empty($row['product_batch_id'])) {
                $candidates = \App\Models\ProductBatch::forCompany($companyId)
                    ->where('purchase_item_id', $orig->id)
                    ->where('remaining_qty', '>', 0)
                    ->get();
                if ($candidates->count() === 1) {
                    $row['product_batch_id'] = $candidates->first()->id;
                } else {
                    throw ValidationException::withMessages([
                        'items' => "Select the batch to return for {$orig->product_name}.",
                    ]);
                }
            }

            if (! $damage && ! empty($row['product_batch_id'])) {
                $batch = \App\Models\ProductBatch::forCompany($companyId)
                    ->with('product:id,parent_product_id')
                    ->find($row['product_batch_id']);

                if (! $batch) {
                    throw ValidationException::withMessages(['items' => 'Selected batch was not found.']);
                }

                $batchProduct = $batch->product;
                $validBatch = $batch->purchase_item_id === $orig->id
                    || ($batchProduct && (string) $batchProduct->parent_product_id === (string) $orig->product_id)
                    || ($batchProduct && (string) $batchProduct->id === (string) $orig->product_id);

                if (! $validBatch) {
                    throw ValidationException::withMessages(['items' => "Batch does not belong to {$orig->product_name}."]);
                }

                if ((float) $batch->remaining_qty < $qty) {
                    throw ValidationException::withMessages([
                        'items' => "Batch {$batch->batch_no} has only {$batch->remaining_qty} available.",
                    ]);
                }

                $productId = $batch->product_id;
                $batchId = $batch->id;
            }

            $share = (float) $orig->qty > 0 ? $qty / (float) $orig->qty : 0;
            $discount = round((float) $orig->discount * $share, 2);
            $calcInput[] = ['qty' => $qty, 'rate' => (float) $orig->rate, 'discount' => $discount, 'gst_rate' => (float) $orig->gst_rate];
            $meta[] = [
                'orig' => $orig,
                'product_id' => $productId,
                'product_batch_id' => $batchId,
                'damage_entry_id' => $damage?->id,
                'from_damage' => (bool) $damage,
                'reason' => filled($row['reason'] ?? null) ? trim($row['reason']) : null,
            ];
        }

        $computed = $this->calculator->compute($calcInput, (bool) $purchase->is_interstate, 0);

        return DB::transaction(function () use ($companyId, $data, $purchase, $computed, $meta) {
            $return = $this->returns->create([
                'company_id'       => $companyId,
                'purchase_id'   => $purchase->id,
                'location_id'   => $purchase->location_id,
                'supplier_id'   => $purchase->supplier_id,
                'refund_mode'   => $data['refund_mode'] ?? 'advance',
                'return_no'     => $this->returns->nextReturnNo($companyId),
                'return_date'   => $data['return_date'],
                'is_interstate' => (bool) $purchase->is_interstate,
                'reason'        => $data['reason'] ?? null,
                'notes'         => $data['notes'] ?? null,
                'subtotal'      => $computed['totals']['subtotal'],
                'tax_total'     => $computed['totals']['tax_total'],
                'grand_total'   => $computed['totals']['grand_total'],
                'status'        => 'draft',
            ]);

            // Default batch from purchase line; explicit batch_id from split selection overrides.
            $batchByItem = \App\Models\ProductBatch::forCompany($companyId)
                ->whereIn('purchase_item_id', collect($computed['items'])->map(fn ($l, $i) => $meta[$i]['orig']->id)->all())
                ->pluck('id', 'purchase_item_id');

            $rows = [];
            foreach ($computed['items'] as $i => $line) {
                $entry = $meta[$i];
                $orig = $entry['orig'];
                $rows[] = [
                    'purchase_item_id' => $orig->id,
                    'product_id'       => $entry['product_id'],
                    'product_batch_id' => $entry['product_batch_id'] ?? ($batchByItem[$orig->id] ?? null),
                    'damage_entry_id'  => $entry['damage_entry_id'] ?? null,
                    'product_name'     => $orig->product_name,
                    'hsn_code'         => $orig->hsn_code,
                    'qty'              => $line['qty'],
                    'rate'             => $line['rate'],
                    'gst_rate'         => $line['gst_rate'],
                    'taxable_value'    => $line['taxable_value'],
                    'cgst_amount'      => $line['cgst_amount'],
                    'sgst_amount'      => $line['sgst_amount'],
                    'igst_amount'      => $line['igst_amount'],
                    'line_total'       => $line['line_total'],
                    'unit_cost'        => $orig->landed_unit_cost,
                    'reason'           => $entry['reason'] ?? null,
                ];
            }
            $return->items()->createMany($rows);

            return $return->load(['supplier', 'purchase:id,purchase_no', 'items']);
        });
    }
}
