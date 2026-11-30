<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\BulkSplit\StoreBulkSplitRequest;
use App\Http\Resources\BulkSplitResource;
use App\Models\BulkSplit;
use App\Models\Product;
use App\Services\BulkSplitService;
use App\Support\Api\ApiResponse;
use App\Support\Api\AssertsRecordCompany;
use App\Support\Api\ResolvesFilterCompany;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class BulkSplitController extends Controller
{
    use ApiResponse, AssertsRecordCompany, ResolvesFilterCompany;

    public function __construct(private readonly BulkSplitService $splits) {}

    public function index(Request $request): JsonResponse
    {
        $this->allow($request, 'bulk_splits.view');

        return $this->ok(BulkSplitResource::collection($this->splits->list($this->listCompanyId($request), $request->only(['search', 'status', 'per_page', 'from', 'to']))));
    }

    public function formData(Request $request): JsonResponse
    {
        $company = $this->company($request);
        $this->allow($request, 'bulk_splits.create');

        $batches = \App\Models\ProductBatch::forCompany($company->id)
            ->where('remaining_qty', '>', 0)
            ->orderBy('batch_no')
            ->get(['id', 'product_id', 'batch_no', 'barcode', 'remaining_qty', 'cost_price', 'pack_size', 'pack_unit'])
            ->groupBy('product_id');

        $products = Product::forCompany($company->id)
            ->where('status', 'active')
            ->with('unit:id,short_name,name')
            ->orderBy('name')
            ->get(['id', 'sku', 'name', 'current_stock', 'cost_price', 'retail_price', 'unit_id', 'pack_size', 'pack_unit'])
            ->map(fn ($p) => [
                'id' => $p->id, 'sku' => $p->sku, 'name' => $p->name,
                'current_stock' => (float) $p->current_stock, 'cost_price' => (float) $p->cost_price,
                'retail_price' => (float) $p->retail_price,
                'pack_size' => $p->pack_size !== null ? (float) $p->pack_size : null, 'pack_unit' => $p->pack_unit,
                'unit_id' => $p->unit_id, 'unit' => $p->unit?->short_name ?? $p->unit?->name,
                'batches' => ($batches[$p->id] ?? collect())->map(fn ($b) => [
                    'id' => $b->id,
                    'batch_no' => $b->batch_no,
                    'barcode' => $b->barcode,
                    'remaining_qty' => (float) $b->remaining_qty,
                    'cost_price' => (float) $b->cost_price,
                    'pack_size' => (float) $b->pack_size > 0 ? (float) $b->pack_size : null, 'pack_unit' => $b->pack_unit,
                ])->values(),
            ]);

        $units = \App\Models\ProductUnit::query()->where('company_id', $company->id)->orderBy('name')->get(['id', 'name', 'short_name']);

        return $this->ok(['products' => $products, 'units' => $units]);
    }

    public function store(StoreBulkSplitRequest $request): JsonResponse
    {
        $company = $this->company($request);
        $split = $this->splits->create($company->id, $request->validated(), $request->user()->id);

        if ($request->boolean('confirm_immediately')) {
            abort_unless($request->user()->hasPermission('bulk_splits.confirm', $company->id), 403);
            $split = $this->splits->confirm($split, $request->user()->id);

            return $this->created(new BulkSplitResource($split), 'Split confirmed — products created and stock updated.');
        }

        return $this->created(new BulkSplitResource($split), 'Split saved as draft.');
    }

    public function show(Request $request, BulkSplit $bulkSplit): JsonResponse
    {
        $this->allow($request, 'bulk_splits.view');
        $this->assertRecordCompany($request, $bulkSplit);

        $bulkSplit->load([
            'items.units',
            'items.product:id,sku,name,barcode,unit_id',
            'items.product.unit:id,short_name,name',
            'sourceProduct:id,sku,name',
        ]);

        $batches = \App\Models\ProductBatch::forCompany($bulkSplit->company_id)
            ->where('bulk_split_id', $bulkSplit->id)
            ->get(['id', 'product_id', 'batch_no', 'barcode', 'qty', 'remaining_qty', 'cost_price', 'status', 'received_at']);

        $batchByProduct = $batches->keyBy('product_id');
        $bulkSplit->items->each(function ($item) use ($batchByProduct) {
            $item->setRelation('splitBatch', $batchByProduct->get($item->product_id));
        });

        return $this->ok(new BulkSplitResource($bulkSplit));
    }

    public function confirm(Request $request, BulkSplit $bulkSplit): JsonResponse
    {
        $this->allow($request, 'bulk_splits.confirm');
        $this->assertRecordCompany($request, $bulkSplit, writable: true);

        return $this->ok(new BulkSplitResource($this->splits->confirm($bulkSplit, $request->user()->id)), 'Split confirmed — stock updated.');
    }

    public function destroy(Request $request, BulkSplit $bulkSplit): JsonResponse
    {
        $this->allow($request, 'bulk_splits.delete');
        $this->assertRecordCompany($request, $bulkSplit, writable: true);
        $this->splits->cancel($bulkSplit, $request->user()->id);

        return $this->message('Split cancelled.');
    }

    private function company(Request $request)
    {
        return $request->attributes->get('company');
    }

    private function allow(Request $request, string $permission): void
    {
        abort_unless($request->user()->hasPermission($permission, $this->company($request)->id), 403);
    }

}
