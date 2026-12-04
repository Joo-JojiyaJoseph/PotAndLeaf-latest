<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\Purchase\StorePurchaseRequest;
use App\Http\Requests\Purchase\UpdatePurchaseRequest;
use App\Http\Resources\PurchaseResource;
use App\Models\Location;
use App\Models\Product;
use App\Models\Purchase;
use App\Models\Supplier;
use App\Services\PurchaseService;
use App\Support\Api\ApiResponse;
use App\Support\Api\AssertsRecordCompany;
use App\Support\Api\ResolvesFilterCompany;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class PurchaseController extends Controller
{
    use ApiResponse, AssertsRecordCompany, ResolvesFilterCompany;

    public function __construct(private readonly PurchaseService $purchases) {}

    public function index(Request $request): JsonResponse
    {
        abort_unless($request->user()->hasPermission('purchases.view', $this->company($request)->id), 403);

        $filters = $request->only(['search', 'status', 'supplier_id', 'per_page', 'from', 'to']);

        return $this->ok(PurchaseResource::collection($this->purchases->list($this->listCompanyId($request), $filters)));
    }

    /** Options the purchase entry form needs: suppliers, products, tax rates. */
    public function formData(Request $request): JsonResponse
    {
        $company = $this->company($request);
        $this->allow($request, 'purchases.create');

        $suppliers = Supplier::query()->forCompany($company->id)->atBranch()
            ->where('status', 'active')
            ->orderBy('name')
            ->get(['id', 'name', 'supplier_code', 'state'])
            ->map(fn ($s) => [
                'id' => $s->id, 'name' => $s->name,
                'supplier_code' => $s->supplier_code, 'state' => $s->state,
            ]);

        $products = Product::query()->forCompany($company->id)
            ->where('status', 'active')
            ->with('unit:id,short_name,name')
            ->orderBy('name')
            ->get(['id', 'name', 'sku', 'hsn_code', 'gst_rate', 'cost_price', 'mrp', 'retail_price', 'wholesale_price', 'dealer_price', 'unit_id', 'length_cm', 'width_cm', 'height_cm', 'images', 'pack_size', 'pack_unit'])
            ->map(fn ($p) => [
                'id' => $p->id, 'name' => $p->name, 'sku' => $p->sku, 'image' => \App\Support\Media\MediaUrl::resolveMany($p->images ?? [])[0] ?? null,
                'hsn_code' => $p->hsn_code, 'gst_rate' => (float) $p->gst_rate,
                'cost_price' => (float) $p->cost_price,
                'mrp' => (float) $p->mrp, 'retail_price' => (float) $p->retail_price,
                'wholesale_price' => (float) $p->wholesale_price, 'dealer_price' => (float) $p->dealer_price,
                'unit' => $p->unit?->short_name ?? $p->unit?->name,
                'length_cm' => (float) $p->length_cm,
                'width_cm' => (float) $p->width_cm,
                'height_cm' => (float) $p->height_cm,
                'pack_size' => (float) $p->pack_size > 0 ? (float) $p->pack_size : null, 'pack_unit' => $p->pack_unit,
            ]);

        $units = \App\Models\ProductUnit::query()->where('company_id', $company->id)->orderBy('name')->get(['id', 'name', 'short_name']);

        return $this->ok([
            'units'     => $units,
            'suppliers' => $suppliers,
            'products'  => $products,
            // The branch or godown the goods are received into.
            'locations' => Location::forCompany($company->id)->where('is_active', true)->when(\App\Support\BranchScope::id(), fn ($q, $own) => $q->whereKey($own))->orderByDesc('is_default')->orderBy('name')
                ->get(['id', 'name', 'type', 'is_default'])
                ->map(fn ($l) => ['id' => $l->id, 'name' => $l->name, 'type' => $l->type, 'is_default' => (bool) $l->is_default]),
            'my_location_id' => $request->user()->is_super_admin ? null : $request->user()->locationIdFor($company->id),
            'tax_rates' => [0, 5, 12, 18, 28],
            // Settings → "Freight / loading on purchases is paid to the supplier".
            'freight_to_supplier' => app(\App\Services\SettingsService::class)->get($company->id, 'landed_cost_payable_to_supplier') !== '0',
        ]);
    }

    public function store(StorePurchaseRequest $request): JsonResponse
    {
        $company = $this->company($request);
        $purchase = $this->purchases->create($company->id, $request->validated(), $request->user()->id);

        return $this->created(new PurchaseResource($purchase), 'Purchase saved as draft.');
    }

    public function show(Request $request, Purchase $purchase): JsonResponse
    {
        $this->allow($request, 'purchases.view');
        $this->assertRecordCompany($request, $purchase);

        return $this->ok(new PurchaseResource($purchase->load(['supplier', 'location:id,name,type', 'items', 'supplierPayments', 'paymentAllocations.payment', 'purchaseOrder:id,purchase_id,po_no', 'createdBy:id,name', 'company:id,name,legal_name,gst_number,address,phone,state,state_code'])));
    }

    public function update(UpdatePurchaseRequest $request, Purchase $purchase): JsonResponse
    {
        $this->assertRecordCompany($request, $purchase, writable: true, writableMessage: 'Switch to the purchase company to edit or confirm this purchase.');
        // A bill made from a purchase order keeps that order's supplier.
        $po = $purchase->purchaseOrder()->first(['id', 'po_no', 'supplier_id']);
        if ($po && (string) $request->input('supplier_id') !== (string) $po->supplier_id) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'supplier_id' => "This purchase was made from purchase order {$po->po_no}, so its supplier cannot be changed.",
            ]);
        }
        $updated = $this->purchases->update($purchase, $request->validated(), $request->user()->id);

        return $this->ok(new PurchaseResource($updated), 'Purchase updated.');
    }

    public function confirm(Request $request, Purchase $purchase): JsonResponse
    {
        $this->allow($request, 'purchases.confirm');
        $this->assertRecordCompany($request, $purchase, writable: true, writableMessage: 'Switch to the purchase company to edit or confirm this purchase.');
        $confirmed = $this->purchases->confirm($purchase, $request->user()->id);

        return $this->ok(new PurchaseResource($confirmed), 'Purchase confirmed and stock posted.');
    }

    public function destroy(Request $request, Purchase $purchase): JsonResponse
    {
        $this->allow($request, 'purchases.delete');
        $this->assertRecordCompany($request, $purchase, writable: true, writableMessage: 'Switch to the purchase company to edit or confirm this purchase.');
        $this->purchases->cancel($purchase, $request->user()->id);

        return $this->message('Purchase cancelled.');
    }

    /** Batches (and their barcodes) created when this purchase was confirmed. */
    public function batches(Request $request, Purchase $purchase): JsonResponse
    {
        $this->allow($request, 'purchases.view');
        $this->assertRecordCompany($request, $purchase);

        $batches = \App\Models\ProductBatch::forCompany($purchase->company_id)
            ->where('purchase_id', $purchase->id)
            ->with(['product:id,sku,name,mrp,retail_price', 'supplier:id,name', 'purchase:id,purchase_no'])
            ->orderBy('batch_no')
            ->get();

        return $this->ok(\App\Http\Resources\ProductBatchResource::collection($batches));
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
