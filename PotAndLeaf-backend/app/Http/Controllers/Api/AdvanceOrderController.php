<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\AdvanceOrder\StoreAdvanceOrderRequest;
use App\Http\Resources\AdvanceOrderResource;
use App\Models\AdvanceOrder;
use App\Models\Customer;
use App\Models\Product;
use App\Services\AdvanceOrderService;
use App\Services\CustomerOrderNotificationService;
use App\Support\Api\ApiResponse;
use App\Support\Api\AssertsRecordCompany;
use App\Support\Api\ResolvesFilterCompany;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AdvanceOrderController extends Controller
{
    use ApiResponse, AssertsRecordCompany, ResolvesFilterCompany;

    public function __construct(private readonly AdvanceOrderService $orders) {}

    public function index(Request $request): JsonResponse
    {
        $this->allow($request, 'advance.view');

        return $this->ok(AdvanceOrderResource::collection($this->orders->list($this->listCompanyId($request), $request->only(['search', 'status', 'per_page', 'from', 'to']))));
    }

    public function formData(Request $request): JsonResponse
    {
        $company = $this->company($request);
        $this->allow($request, 'advance.create');

        $customers = Customer::forCompany($company->id)->atBranch()->where('status', 'active')->orderBy('name')
            ->get(['id', 'name'])->map(fn ($c) => ['id' => $c->id, 'name' => $c->name]);
        $products = Product::forCompany($company->id)->where('status', 'active')->orderBy('name')
            ->get(['id', 'sku', 'name', 'retail_price', 'gst_rate', 'images'])
            ->map(fn ($p) => ['id' => $p->id, 'sku' => $p->sku, 'name' => $p->name, 'image' => \App\Support\Media\MediaUrl::resolveMany($p->images ?? [])[0] ?? null, 'retail_price' => (float) $p->retail_price, 'gst_rate' => (float) $p->gst_rate]);

        return $this->ok(['customers' => $customers, 'products' => $products]);
    }

    public function store(StoreAdvanceOrderRequest $request): JsonResponse
    {
        $company = $this->company($request);
        $order = $this->orders->create($company->id, $request->validated(), $request->user()->id);
        // Booking confirmation to the customer (best-effort; never blocks saving).
        app(CustomerOrderNotificationService::class)->notifyAdvanceOrder($order, 'booked');

        return $this->created(new AdvanceOrderResource($order), 'Advance order booked.');
    }

    public function show(Request $request, AdvanceOrder $advanceOrder): JsonResponse
    {
        $this->allow($request, 'advance.view');
        $this->assertRecordCompany($request, $advanceOrder);

        return $this->ok(new AdvanceOrderResource($advanceOrder->load(['items', 'customer:id,name,type'])));
    }

    public function fulfill(Request $request, AdvanceOrder $advanceOrder): JsonResponse
    {
        $this->allow($request, 'advance.fulfill');
        $this->assertRecordCompany($request, $advanceOrder, writable: true);
        $result = $this->orders->fulfill($advanceOrder, $request->user()->id);

        return $this->ok(['sale_id' => $result['sale_id']], 'Draft sale created from advance order.');
    }

    /** Staff action: WhatsApp the customer that the booking is ready to collect. */
    public function notify(Request $request, AdvanceOrder $advanceOrder, CustomerOrderNotificationService $notifications): JsonResponse
    {
        $this->allow($request, 'advance.view');
        $this->assertRecordCompany($request, $advanceOrder);
        $result = $notifications->notifyAdvanceOrder($advanceOrder, 'ready');

        return $result['success']
            ? $this->ok(['provider' => $result['provider'] ?? null], 'Customer notified on WhatsApp.')
            : $this->message($result['message'], 422);
    }

    public function destroy(Request $request, AdvanceOrder $advanceOrder): JsonResponse
    {
        $this->allow($request, 'advance.delete');
        $this->assertRecordCompany($request, $advanceOrder, writable: true);
        $this->orders->cancel($advanceOrder);

        return $this->message('Advance order cancelled.');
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
