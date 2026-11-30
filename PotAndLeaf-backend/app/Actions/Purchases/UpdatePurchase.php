<?php

namespace App\Actions\Purchases;

use App\Models\Product;
use App\Models\Purchase;
use App\Repositories\Contracts\PurchaseRepositoryInterface;
use App\Support\Purchasing\PurchaseCalculator;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class UpdatePurchase
{
    public function __construct(
        private readonly PurchaseRepositoryInterface $purchases,
        private readonly PurchaseCalculator $calculator,
    ) {}

    /** @param array<string,mixed> $data */
    public function handle(Purchase $purchase, array $data, ?int $userId = null): Purchase
    {
        if (! $purchase->isDraft()) {
            throw ValidationException::withMessages([
                'status' => 'Only draft purchases can be edited.',
            ]);
        }

        $companyId = $purchase->company_id;
        if (! empty($data['company_id']) && (string) $data['company_id'] !== (string) $companyId) {
            $companyId = $data['company_id'];
            $supplierOk = \App\Models\Supplier::query()
                ->where('company_id', $companyId)
                ->whereKey($data['supplier_id'])
                ->where('status', 'active')
                ->exists();
            if (! $supplierOk) {
                throw ValidationException::withMessages([
                    'company_id' => 'Supplier must belong to the selected company.',
                ]);
            }
            $productIds = collect($data['items'])->pluck('product_id')->filter()->all();
            $productsOk = count($productIds) === \App\Models\Product::forCompany($companyId)->whereIn('id', $productIds)->count();
            if (! $productsOk) {
                throw ValidationException::withMessages([
                    'company_id' => 'All products must belong to the selected company.',
                ]);
            }
        }

        $computed = $this->calculator->compute(
            $data['items'],
            (bool) ($data['is_interstate'] ?? false),
            (float) ($data['landed_cost_total'] ?? 0),
            (float) ($data['discount_amount'] ?? 0),
        );

        $snapshots = Product::forCompany($companyId)
            ->whereIn('id', collect($data['items'])->pluck('product_id')->filter()->all())
            ->get(['id', 'name', 'hsn_code'])->keyBy('id');

        return DB::transaction(function () use ($purchase, $data, $computed, $snapshots, $companyId) {
            $this->purchases->update($purchase, [
                'company_id'    => $companyId,
                'supplier_id'   => $data['supplier_id'],
                'invoice_no'    => filled($data['invoice_no'] ?? null) ? trim($data['invoice_no']) : null,
                'invoice_date'  => $data['invoice_date'] ?? null,
                'purchase_date' => $data['purchase_date'],
                'is_interstate' => (bool) ($data['is_interstate'] ?? false),
                'agent_code'    => filled($data['agent_code'] ?? null) ? trim($data['agent_code']) : null,
                'notes'         => $data['notes'] ?? null,
                ...(filled($data['location_id'] ?? null) ? ['location_id' => $data['location_id']] : []),
                ...$computed['totals'],
            ]);

            $purchase->items()->delete();

            $rows = [];
            foreach ($computed['items'] as $i => $line) {
                $productId = $data['items'][$i]['product_id'] ?? null;
                $snapshot = $productId ? $snapshots->get($productId) : null;
                $rows[] = [
                    'product_id'       => $productId,
                    'product_name'     => $snapshot->name ?? 'Item',
                    'hsn_code'         => $snapshot->hsn_code ?? null,
                    'qty'              => $line['qty'],
                    'rate'             => $line['rate'],
                    'discount'         => $line['discount'],
                    'taxable_value'    => $line['taxable_value'],
                    'gst_rate'         => $line['gst_rate'],
                    'cgst_amount'      => $line['cgst_amount'],
                    'sgst_amount'      => $line['sgst_amount'],
                    'igst_amount'      => $line['igst_amount'],
                    'line_total'       => $line['line_total'],
                    'landed_alloc'     => $line['landed_alloc'],
                    'landed_unit_cost' => $line['landed_unit_cost'],
                    'mrp'               => CreatePurchase::price($data['items'][$i]['mrp'] ?? null),
                    'retail_price'      => CreatePurchase::price($data['items'][$i]['retail_price'] ?? null),
                    'wholesale_price'   => CreatePurchase::price($data['items'][$i]['wholesale_price'] ?? null),
                    'dealer_price'      => CreatePurchase::price($data['items'][$i]['dealer_price'] ?? null),
                    'is_bulk'           => (bool) ($data['items'][$i]['is_bulk'] ?? false),
                    'sell_as'           => $data['items'][$i]['sell_as'] ?? null,
                    'units_per_set'     => $data['items'][$i]['units_per_set'] ?? null,
                    'pack_size'         => CreatePurchase::price($data['items'][$i]['pack_size'] ?? null),
                    'pack_unit'         => filled($data['items'][$i]['pack_size'] ?? null) ? ($data['items'][$i]['pack_unit'] ?? null) : null,
                    'split_product_id'  => $data['items'][$i]['split_product_id'] ?? null,
                    'set_product_id'    => $data['items'][$i]['set_product_id'] ?? null,
                ];
            }
            $purchase->items()->createMany($rows);

            return $purchase->load(['supplier', 'items']);
        });
    }
}
