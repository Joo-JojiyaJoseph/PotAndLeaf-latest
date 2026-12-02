<?php

namespace App\Actions\Products;

use App\Models\Product;
use App\Repositories\Contracts\ProductRepositoryInterface;
use App\Services\InventoryService;
use Illuminate\Support\Facades\DB;

class CreateProduct
{
    public function __construct(
        private readonly ProductRepositoryInterface $products,
        private readonly InventoryService $inventory,
        private readonly \App\Services\LocationStockService $locationStock,
    ) {}

    /** @param array<string,mixed> $data */
    public function handle(int|string $companyId, array $data, ?int $userId = null): Product
    {
        return DB::transaction(function () use ($companyId, $data, $userId) {
            $suppliers = $this->pullSuppliers($data);
            // Reorder level left blank: use the company's "Default reorder alert qty" (Settings).
            if (! isset($data['reorder_level']) || $data['reorder_level'] === '') {
                $data['reorder_level'] = app(\App\Services\SettingsService::class)->getFloat($companyId, 'reorder_alert_default');
            }
            $data = $this->normalizeDecimals($data);

            if (empty($data['sku'])) {
                $data['sku'] = \App\Support\Numbering\DocumentNumber::next(Product::query()->where('company_id', $companyId), 'sku', 'SKU-', 5);
            }

            $opening = (float) ($data['opening_stock'] ?? 0);
            $openingLocationId = $data['opening_location_id'] ?? null;
            unset($data['opening_location_id']);

            $product = $this->products->create([
                ...$data,
                'company_id'    => $companyId,
                'current_stock' => 0,
            ]);

            $product->suppliers()->sync($suppliers);

            if ($opening > 0) {
                $this->inventory->post(
                    $product,
                    'in',
                    $opening,
                    (float) ($product->cost_price ?? 0),
                    'opening_stock',
                    $product->id,
                    'Opening stock on product create',
                    $userId,
                );
                $product->save();
                $this->inventory->adjustOpeningBatch($product, $opening, filled($openingLocationId) ? (string) $openingLocationId : null);
                // Opening stock in a branch / godown other than the main one: put it on that location's row
                // (the main location simply holds whatever the others do not).
                if (filled($openingLocationId)) {
                    $loc = \App\Models\Location::forCompany($companyId)->where('is_active', true)->find($openingLocationId);
                    if (! $loc) {
                        throw \Illuminate\Validation\ValidationException::withMessages(['opening_location_id' => 'Choose a branch or godown of this company.']);
                    }
                    $this->locationStock->adjust($companyId, $loc->id, $product->id, 'in', $opening);
                }
            }

            return $product->load('suppliers');
        });
    }

    /** Coalesce null pricing/stock into 0 — DB columns are NOT NULL. */
    private function normalizeDecimals(array $data): array
    {
        foreach ([
            'gst_rate', 'mrp', 'cost_price', 'dealer_price',
            'wholesale_price', 'retail_price', 'reorder_level', 'opening_stock',
        ] as $field) {
            if (! array_key_exists($field, $data) || $data[$field] === null || $data[$field] === '') {
                $data[$field] = 0;
            }
        }

        return $data;
    }

    /**
     * Convert the form's supplier rows into a sync payload:
     * [supplier_id => ['supplier_price' => x, 'is_primary' => bool]]
     */
    private function pullSuppliers(array &$data): array
    {
        $rows = $data['suppliers'] ?? [];
        unset($data['suppliers']);

        return collect($rows)
            ->filter(fn ($r) => filled($r['supplier_id'] ?? null))
            ->mapWithKeys(fn ($r) => [
                $r['supplier_id'] => [
                    'supplier_price' => $r['supplier_price'] ?? 0,
                    'is_primary'     => (bool) ($r['is_primary'] ?? false),
                ],
            ])->all();
    }
}
