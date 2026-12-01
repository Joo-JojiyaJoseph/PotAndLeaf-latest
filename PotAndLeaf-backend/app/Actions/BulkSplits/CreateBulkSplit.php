<?php

namespace App\Actions\BulkSplits;

use App\Models\BulkSplit;
use App\Models\Product;
use App\Repositories\Contracts\BulkSplitRepositoryInterface;
use App\Support\Purchasing\BulkSplitCalculator;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class CreateBulkSplit
{
    public function __construct(
        private readonly BulkSplitRepositoryInterface $splits,
        private readonly BulkSplitCalculator $calculator,
    ) {}

    /** @param array<string,mixed> $data */
    public function handle(int|string $companyId, array $data, ?int $userId = null): BulkSplit
    {
        $source = Product::forCompany($companyId)->find($data['source_product_id']);
        if (! $source) {
            throw ValidationException::withMessages(['source_product_id' => 'Source product not found.']);
        }

        $batch = \App\Models\ProductBatch::forCompany($companyId)->find($data['source_batch_id'] ?? null);
        if (! $batch || (string) $batch->product_id !== (string) $source->id) {
            throw ValidationException::withMessages(['source_batch_id' => 'Select a batch that belongs to this product.']);
        }
        if ((float) $batch->remaining_qty <= 0) {
            throw ValidationException::withMessages(['source_batch_id' => 'The selected batch has no quantity left to split.']);
        }

        $sourceQty = (float) $data['source_qty'];
        $packMode = ($data['split_mode'] ?? null) === 'pack';
        if ($packMode && (float) $batch->pack_size > 0) {
            // this lot's own pack content wins over the product's default (not saved on the product)
            $source->pack_size = $batch->pack_size;
            $source->pack_unit = $batch->pack_unit;
        }
        if ($packMode) {
            if ((float) $source->pack_size <= 0 && (float) ($data['pack_size'] ?? 0) > 0) {
                // weight entered right on the split page: remember it on the product for next time
                $source->update(['pack_size' => (float) $data['pack_size'], 'pack_unit' => $data['pack_unit'] ?? null]);
            }
            if ((float) $source->pack_size <= 0) {
                throw ValidationException::withMessages(['source_product_id' => 'Set what one pack contains on this product first.']);
            }
            // each output row: qty = number of packets, weight = content of one packet
            $data['items'] = collect($data['items'])->map(fn ($i) => $i + ['weight' => (float) ($i['size'] ?? 1)])->map(fn ($i) => array_merge($i, ['weight' => (float) ($i['size'] ?? 1)]))->all();
        }
        if ($sourceQty > (float) $batch->remaining_qty + 1e-6) {
            throw ValidationException::withMessages([
                'source_qty' => "Available quantity cannot exceed this batch ({$batch->remaining_qty}).",
            ]);
        }
        $totalSplitQty = $packMode ? $sourceQty : collect($data['items'])->sum(fn ($item) => (float) ($item['qty'] ?? 0));

        if ($totalSplitQty <= 0) {
            throw ValidationException::withMessages(['items' => 'Total split quantity must be greater than zero.']);
        }

        if (! $packMode && $totalSplitQty > $sourceQty) {
            throw ValidationException::withMessages([
                'items' => 'Total split quantity cannot exceed the available bulk quantity.',
            ]);
        }

        if ($sourceQty > (float) $source->current_stock) {
            throw ValidationException::withMessages([
                'source_qty' => "Available quantity cannot exceed stock on hand ({$source->current_stock}).",
            ]);
        }

        $unitCost = (float) $batch->cost_price;
        $totalCost = round($totalSplitQty * $unitCost, 2);

        $allocated = $this->calculator->allocate($totalCost, $data['items']);

        $autoCreate = (bool) ($data['auto_create_products'] ?? true);
        $productIds = collect($data['items'])->pluck('product_id')->filter()->values();
        $names = $productIds->isNotEmpty()
            ? Product::forCompany($companyId)->whereIn('id', $productIds)->pluck('name', 'id')
            : collect();

        return DB::transaction(function () use ($companyId, $data, $source, $batch, $sourceQty, $unitCost, $totalCost, $totalSplitQty, $allocated, $names, $autoCreate, $packMode) {
            $split = $this->splits->create([
                'company_id'          => $companyId,
                'location_id'         => $data['location_id'] ?? \App\Support\BranchScope::defaultFor($companyId),
                'source_product_id'   => $source->id,
                'source_batch_id'     => $batch->id,
                'source_purchase_id'  => $data['source_purchase_id'] ?? null,
                'source_product_name' => $source->name,
                'split_no'            => $this->splits->nextSplitNo($companyId),
                'split_date'          => $data['split_date'],
                'source_qty'          => $sourceQty,
                'split_mode'          => $data['split_mode'] ?? null,
                'split_param'         => isset($data['split_param']) ? (float) $data['split_param'] : null,
                'pack_size'           => $packMode ? (float) $source->pack_size : null,
                'pack_unit'           => $packMode ? $source->pack_unit : null,
                'split_total_qty'     => $totalSplitQty,
                'source_unit_cost'    => $unitCost,
                'total_cost'          => $totalCost,
                'status'              => 'draft',
                'notes'               => $data['notes'] ?? null,
            ]);

            $rows = [];
            foreach ($allocated as $i => $a) {
                $line = $data['items'][$i];
                $productId = $line['product_id'] ?? null;
                $sequence = $i + 1;
                $label = $line['split_label'] ?? ($packMode ? rtrim(rtrim(number_format((float) $line['size'], 3, '.', ''), '0'), '.').' '.$source->pack_unit : sprintf('Split %03d', $sequence));
                $marginPct = (float) ($data['markup_percent'] ?? 40);
                $unitCostLine = (float) $a['unit_cost'];
                $suggested = round($unitCostLine * (1 + $marginPct / 100), 2);
                $retail = isset($line['retail_price']) ? (float) $line['retail_price'] : $suggested;

                $productName = $productId
                    ? ($names[$productId] ?? 'Item')
                    : ($source->name.' - '.$label);

                $rows[] = [
                    'product_id'       => $autoCreate ? null : $productId,
                    'product_name'     => $productName,
                    'split_label'      => $label,
                    'split_sequence'   => $sequence,
                    'qty'              => $a['qty'],
                    'weight'           => $a['weight'],
                    'pack_content'     => $packMode ? (float) $line['size'] : null,
                    'cost_alloc'       => $a['cost_alloc'],
                    'unit_cost'        => $a['unit_cost'],
                    'suggested_retail' => $suggested,
                    'retail_price'     => $retail,
                    'mrp'              => isset($line['mrp']) && $line['mrp'] !== '' ? (float) $line['mrp'] : null,
                    'wholesale_price'  => isset($line['wholesale_price']) && $line['wholesale_price'] !== '' ? (float) $line['wholesale_price'] : null,
                    'dealer_price'     => isset($line['dealer_price']) && $line['dealer_price'] !== '' ? (float) $line['dealer_price'] : null,
                    'unit_id'          => ! empty($line['unit_id']) ? (string) $line['unit_id'] : null,
                ];
            }
            $split->items()->createMany($rows);

            return $split->load(['items', 'sourceProduct:id,sku,name,current_stock']);
        });
    }
}
