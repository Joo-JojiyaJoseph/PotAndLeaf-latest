<?php

namespace App\Actions\BulkSplits;

use App\Models\BulkSplit;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Services\InventoryService;
use Illuminate\Support\Facades\DB;

class CancelBulkSplit
{
    public function __construct(private readonly InventoryService $inventory) {}

    public function handle(BulkSplit $split, ?int $userId = null): BulkSplit
    {
        return DB::transaction(function () use ($split, $userId) {
            if ($split->isConfirmed()) {
                $split->loadMissing('items');
                $reversalQty = (float) ($split->split_total_qty ?? $split->items->sum('qty'));

                $source = Product::forCompany($split->company_id)->lockForUpdate()->find($split->source_product_id);
                $branchStock = app(\App\Services\LocationStockService::class);
                if ($source) {
                    $branchStock->adjust($split->company_id, $split->location_id, $source->id, 'in', $reversalQty);
                    $this->inventory->post(
                        product: $source,
                        direction: 'in',
                        qty: $reversalQty,
                        unitCost: (float) $split->source_unit_cost,
                        referenceType: 'bulk-split-cancel',
                        referenceId: $split->id,
                        note: "Reversal of {$split->split_no}",
                        userId: $userId,
                    );
                    $source->save();
                }

                foreach ($split->items as $item) {
                    if (! $item->product_id) {
                        continue;
                    }
                    $target = Product::forCompany($split->company_id)->lockForUpdate()->find($item->product_id);
                    if (! $target) {
                        continue;
                    }
                    $branchStock->adjust($split->company_id, $split->location_id, $target->id, 'out', (float) $item->qty);
                    $this->inventory->post(
                        product: $target,
                        direction: 'out',
                        qty: (float) $item->qty,
                        unitCost: (float) $item->unit_cost,
                        referenceType: 'bulk-split-cancel',
                        referenceId: $split->id,
                        note: "Reversal of {$split->split_no}",
                        userId: $userId,
                    );
                    $target->update(['status' => 'inactive']);
                    $target->save();

                    ProductBatch::forCompany($split->company_id)
                        ->where('product_id', $target->id)
                        ->where('bulk_split_id', $split->id)
                        ->update(['status' => 'archived', 'remaining_qty' => 0]);
                }
            }

            $split->update(['status' => 'cancelled']);

            return $split->refresh();
        });
    }
}
