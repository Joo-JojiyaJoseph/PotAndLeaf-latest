<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Resources\ProductResource;
use App\Http\Resources\StockLedgerResource;
use App\Models\Product;
use App\Services\InventoryService;
use App\Services\ReportExportService;
use App\Support\Api\ApiResponse;
use App\Support\Api\ResolvesFilterCompany;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class InventoryController extends Controller
{
    use ApiResponse, ResolvesFilterCompany;

    public function __construct(
        private readonly InventoryService $inventory,
        private readonly ReportExportService $export,
    ) {}

    public function stock(Request $request): JsonResponse
    {
        $companyId = $this->allowList($request);

        $filters = [
            'search'   => $request->query('search'),
            'low_only' => $request->boolean('low_only'),
            'status'   => $request->query('status', 'active'),
            'per_page' => $request->query('per_page'),
        ];

        $levels = $this->inventory->stockLevels($companyId, $filters);
        $levels->loadMissing('unit:id,short_name,name');

        // One branch / godown chosen: show what that location holds instead of the company total.
        if (filled($request->query('location_id'))) {
            $held = \App\Models\LocationStock::query()
                ->where('location_id', $request->query('location_id'))
                ->whereIn('product_id', $levels->getCollection()->pluck('id'))
                ->pluck('qty', 'product_id');
            $levels->getCollection()->each(fn ($p) => $p->setAttribute('current_stock', (float) ($held[$p->id] ?? 0)));
        }

        return $this->ok(ProductResource::collection($levels));
    }

    public function crossBranchStock(Request $request): JsonResponse
    {
        $company = $request->attributes->get('company');
        $user = $request->user();
        abort_unless(
            $user->hasPermission('inventory.view', $company->id)
            || $user->hasPermission('transfers.view', $company->id)
            || $user->hasPermission('transfers.create', $company->id),
            403
        );

        $data = $this->inventory->crossBranchStock(
            $request->user(),
            $company->id,
            $request->query('sku'),
            $request->query('product_id'),
            $request->query('location_id'),
        );

        return $this->ok($data);
    }

    public function alerts(Request $request): JsonResponse
    {
        $companyId = $this->allowList($request);

        return $this->ok(
            $this->inventory->reorderAlerts($companyId)->map(fn ($p) => [
                'id'            => $p->id,
                'sku'           => $p->sku,
                'name'          => $p->name,
                'current_stock' => (float) $p->current_stock,
                'reorder_level' => (float) $p->reorder_level,
            ])
        );
    }

    public function ledgerFormData(Request $request): JsonResponse
    {
        $companyId = $this->allowList($request);

        $products = Product::query()
            ->when($companyId !== null, fn ($q) => $q->forCompany($companyId))
            ->with('company:id,name')
            ->orderBy('name')
            ->get(['id', 'sku', 'name', 'company_id', 'status'])
            ->map(fn ($p) => [
                'id'   => $p->id,
                'sku'  => $p->sku,
                'active' => $p->status === 'active',
                'name' => $companyId === null && $p->company?->name
                    ? "{$p->name} · {$p->company->name}"
                    : $p->name,
            ]);

        return $this->ok([
            'products'         => $products,
            'reference_types'  => $this->referenceTypeOptions(),
        ]);
    }

    public function ledger(Request $request): JsonResponse
    {
        $companyId = $this->allowList($request);
        $filters = $this->ledgerFilters($request);

        return $this->ok(
            StockLedgerResource::collection(
                $this->inventory->ledgerFor($companyId, $filters)
            )
        );
    }

    public function exportLedger(Request $request)
    {
        $companyId = $this->allowList($request);
        $filters = $this->ledgerFilters($request);

        $rows = $this->inventory->ledgerExportRows($companyId, $filters)->map(fn ($e) => [
            'occurred_at'    => optional($e->occurred_at)->toDateTimeString(),
            'sku'            => $e->product?->sku ?? '',
            'product_name'   => $e->product?->name ?? '',
            'direction'      => $e->direction === 'in' ? 'In' : 'Out',
            'qty'            => (float) $e->qty,
            'unit_cost'      => $e->unit_cost !== null ? (float) $e->unit_cost : '',
            'balance_after'  => (float) $e->balance_after,
            'reference_type' => $this->referenceLabel($e->reference_type),
            'note'           => $e->note ?? '',
        ]);

        $headers = ['occurred_at', 'sku', 'product_name', 'direction', 'qty', 'unit_cost', 'balance_after', 'reference_type', 'note'];
        $labels = [
            'occurred_at'    => 'Date & time',
            'sku'            => 'SKU',
            'product_name'   => 'Product',
            'direction'      => 'Direction',
            'qty'            => 'Qty',
            'unit_cost'      => 'Unit cost',
            'balance_after'  => 'Balance after',
            'reference_type' => 'Source',
            'note'           => 'Note',
        ];

        $from = $filters['from'] ?? 'all';
        $to = $filters['to'] ?? 'all';

        return $this->export->excelCsv("stock-ledger-{$from}-{$to}.csv", $rows, $headers, $labels);
    }

    public function valuation(Request $request): JsonResponse
    {
        $companyId = $this->allowList($request);

        return $this->ok($this->inventory->valuation($companyId));
    }

    public function movement(Request $request): JsonResponse
    {
        $companyId = $this->allowList($request);
        $days = max(1, min((int) $request->query('days', 30), 365));

        return $this->ok($this->inventory->movement($companyId, $days));
    }

    public function byLocation(Request $request, \App\Services\LocationStockService $locations): JsonResponse
    {
        $companyId = $this->allowList($request);
        $locationId = $request->query('location_id') ?: null;

        return $this->ok(['balances' => $locations->balances($companyId, $locationId)]);
    }

    /** @return array<string,mixed> */
    private function ledgerFilters(Request $request): array
    {
        $request->validate([
            'product_id'     => ['nullable', 'uuid'],
            'reference_type' => ['nullable', 'string', 'max:40'],
            'direction'      => ['nullable', 'in:in,out'],
            'from'           => ['nullable', 'date'],
            'to'             => ['nullable', 'date', 'after_or_equal:from'],
            'search'         => ['nullable', 'string', 'max:100'],
            'per_page'       => ['nullable', 'integer', 'min:10', 'max:100'],
            'product_status' => ['nullable', 'in:active,inactive,all'],
        ]);

        return $request->only(['product_id', 'reference_type', 'direction', 'from', 'to', 'search', 'per_page', 'product_status']);
    }

    /** @return array<int, array{value: string, label: string}> */
    private function referenceTypeOptions(): array
    {
        return collect([
            'purchase', 'purchase-cancel', 'sale', 'sale-cancel',
            'production', 'production-cancel', 'bulk-split', 'bulk-split-cancel',
            'transfer', 'purchase-return', 'purchase-return-cancel',
            'sales-return', 'sales-return-cancel', 'stock-verification',
            'damage',
            'rental', 'rental-return', 'rental-cancel',
        ])->map(fn ($v) => ['value' => $v, 'label' => $this->referenceLabel($v)])->values()->all();
    }

    private function referenceLabel(?string $type): string
    {
        return match ($type) {
            'purchase'              => 'Purchase',
            'purchase-cancel'       => 'Purchase (reversal)',
            'sale'                  => 'Sale',
            'sale-cancel'           => 'Sale (reversal)',
            'production'            => 'Production',
            'production-cancel'     => 'Production (reversal)',
            'bulk-split'            => 'Bulk split',
            'bulk-split-cancel'     => 'Bulk split (reversal)',
            'transfer'              => 'Stock transfer',
            'purchase-return'       => 'Purchase return',
            'purchase-return-cancel'=> 'Purchase return (reversal)',
            'sales-return'          => 'Sales return',
            'sales-return-cancel'   => 'Sales return (reversal)',
            'stock-verification'    => 'Stock verification',
            'damage'                => 'Damage',
            'rental'                => 'Rental',
            'rental-return'         => 'Rental return',
            'rental-cancel'           => 'Rental (reversal)',
            default                 => $type ? ucfirst(str_replace('-', ' ', $type)) : '—',
        };
    }

    private function allow(Request $request): void
    {
        abort_unless($request->user()->hasPermission('inventory.view', $this->company($request)->id), 403);
    }

    private function allowList(Request $request): ?int
    {
        $this->allow($request);

        return $this->listCompanyId($request);
    }

    private function company(Request $request)
    {
        return $request->attributes->get('company');
    }
}
