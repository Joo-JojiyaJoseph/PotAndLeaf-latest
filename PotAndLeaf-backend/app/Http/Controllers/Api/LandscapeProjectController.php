<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\LandscapeProject;
use App\Models\Location;
use App\Support\Api\ApiResponse;
use App\Support\Api\ResolvesFilterCompany;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/** Landscaping jobs of the company's landscape division(s). */
class LandscapeProjectController extends Controller
{
    use ApiResponse, ResolvesFilterCompany;

    public function formData(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        $companyId = $this->company($request)->id;
        $isHo = (bool) $request->user()->is_super_admin;
        // HO sees the landscape branches of every company (or of the company picked in the filter).
        $listCompany = $isHo ? $this->listCompanyId($request) : $companyId;
        // Customers come from the company of the branch being worked on (HO may pick any).
        $customerCompany = $isHo && filled($request->query('customer_company_id')) ? $request->query('customer_company_id') : ($listCompany ?? $companyId);

        return $this->ok([
            'divisions' => Location::query()->with('company:id,name')
                ->when($listCompany !== null, fn ($q) => $q->forCompany($listCompany))
                ->where('is_landscape', true)->where('is_active', true)->orderBy('name')->get()
                ->map(fn ($l) => ['id' => $l->id, 'name' => $l->name, 'company_id' => $l->company_id, 'company' => $l->company?->name]),
            // Shown only while no branch is a landscape division yet, so it can be switched on from the Landscape page.
            'candidates' => Location::query()->with('company:id,name')
                ->when($listCompany !== null, fn ($q) => $q->forCompany($listCompany))
                ->where('is_active', true)->where('type', '!=', 'godown')->where(fn ($q) => $q->where('is_landscape', false)->orWhereNull('is_landscape'))
                ->orderBy('company_id')->orderBy('name')->get()
                ->map(fn ($l) => ['id' => $l->id, 'name' => $l->name, 'company_id' => $l->company_id, 'company' => $l->company?->name]),
            'services'  => collect(LandscapeProject::SERVICES)->map(fn ($label, $key) => ['value' => $key, 'label' => $label])->values(),
            'statuses'  => LandscapeProject::STATUSES,
            'staff'     => \App\Models\User::query()->companyMembers($companyId, 'active')->orderBy('name')->get()->map(fn ($u) => ['id' => $u->id, 'name' => $u->name])->values(),
            'customers' => Customer::forCompany($customerCompany)->atBranch()->orderBy('name')->limit(500)->get(['id', 'name', 'phone'])
                ->map(fn ($c) => ['id' => $c->id, 'name' => $c->name, 'phone' => $c->phone]),
        ]);
    }

    /** Switch a branch on as a landscape division (HO: any company; others: their own). */
    public function makeDivision(Request $request, Location $location): JsonResponse
    {
        $user = $request->user();
        $own = (string) $location->company_id === (string) $this->company($request)->id;
        abort_unless($user->is_super_admin || ($own && $user->hasPermission('locations.manage', $location->company_id)), 403);
        if ($location->type === 'godown') {
            throw ValidationException::withMessages(['location' => 'A godown cannot be a landscape division. Choose a branch.']);
        }
        $location->forceFill(['is_landscape' => true, 'is_active' => true])->save();

        return $this->ok(['id' => $location->id, 'name' => $location->name], $location->name.' is now a landscape division.');
    }

    public function index(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.view');
        // Super admin: null = every company (the Company filter); everyone else: their own company.
        $companyId = $this->listCompanyId($request);
        $scope = fn ($q) => $companyId === null ? $q : $q->forCompany($companyId);
        $search = trim((string) $request->query('search', ''));

        $page = $scope(LandscapeProject::query())->with('location:id,name', 'company:id,name')
            ->when(filled($request->query('status')), fn ($q) => $q->where('status', $request->query('status')))
            ->when(filled($request->query('location_id')), fn ($q) => $q->where('location_id', $request->query('location_id')))
            ->when($search !== '', fn ($q) => $q->where(fn ($w) => $w->where('title', 'like', "%{$search}%")->orWhere('project_no', 'like', "%{$search}%")->orWhere('customer_name', 'like', "%{$search}%")->orWhere('site_address', 'like', "%{$search}%")))
            ->orderByDesc('created_at')->orderByDesc('id')
            ->paginate(min(100, max(1, (int) $request->query('per_page', 20))));

        return response()->json([
            'data' => collect($page->items())->map(fn ($p) => $this->row($p))->values(),
            'meta' => [
                'current_page' => $page->currentPage(), 'last_page' => $page->lastPage(), 'per_page' => $page->perPage(),
                'total' => $page->total(), 'from' => $page->firstItem(), 'to' => $page->lastItem(),
            ],
            'summary' => [
                'open'      => $scope(LandscapeProject::query())->whereIn('status', ['enquiry', 'quoted', 'approved', 'in_progress'])->count(),
                'quoted'    => (float) $scope(LandscapeProject::query())->whereIn('status', ['quoted', 'approved', 'in_progress'])->sum('quoted_amount'),
                'completed' => $scope(LandscapeProject::query())->where('status', 'completed')->count(),
                'by_status' => $scope(LandscapeProject::query())->selectRaw('status, count(*) as n')->groupBy('status')->pluck('n', 'status'),
                // Profit of completed jobs: finance people only.
                'profit'    => $this->totalProfit($request, $scope),
            ],
            'message' => null,
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        $companyId = $this->company($request)->id;
        // HO creates the project in the company that owns the chosen landscape branch.
        if ($request->user()->is_super_admin && filled($request->input('location_id'))) {
            $companyId = Location::query()->whereKey($request->input('location_id'))->where('is_landscape', true)->value('company_id') ?? $companyId;
        }
        $data = $this->validated($request, $companyId);
        $project = LandscapeProject::create($data + [
            'company_id' => $companyId,
            'project_no' => $this->nextNo($companyId),
            'created_by' => $request->user()->id,
        ]);

        return $this->created($this->row($project->load('location:id,name')), 'Project saved.');
    }

    public function update(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        abort_unless($request->user()->is_super_admin || (string) $landscapeProject->company_id === (string) $this->company($request)->id, 404);
        // Only the fields that were sent change, so editing a title or phone never rewrites the area, plan or amounts.
        $landscapeProject->update($this->validated($request, $landscapeProject->company_id, true));

        return $this->ok($this->row($landscapeProject->fresh('location:id,name')), 'Project updated.');
    }

    public function destroy(Request $request, LandscapeProject $landscapeProject): JsonResponse
    {
        $this->allow($request, 'landscape.manage');
        abort_unless($request->user()->is_super_admin || (string) $landscapeProject->company_id === (string) $this->company($request)->id, 404);
        if (in_array($landscapeProject->status, ['in_progress', 'completed'], true)) {
            throw ValidationException::withMessages(['status' => 'A project that has started or finished cannot be deleted. Mark it cancelled instead.']);
        }
        $landscapeProject->delete();

        return $this->message('Project deleted.');
    }

    /** @return array<string, mixed> */
    private function validated(Request $request, int|string $companyId, bool $partial = false): array
    {
        $rules = [
            'title'            => ['required', 'string', 'max:160'],
            'location_id'      => ['required', 'uuid', Rule::exists('locations', 'id')->where('company_id', $companyId)->where('is_landscape', true)],
            'customer_id'      => ['nullable', 'uuid', Rule::exists('customers', 'id')->where('company_id', $companyId)],
            'customer_name'    => ['nullable', 'string', 'max:160'],
            'customer_phone'   => ['nullable', 'string', 'max:30'],
            'service_type'     => ['required', Rule::in(array_keys(LandscapeProject::SERVICES))],
            'lead_source'      => ['nullable', 'string', 'max:60'],
            'plan_type'        => ['nullable', Rule::in(array_keys(LandscapeProject::PLAN_TYPES))],
            'requirements'     => ['nullable', 'string', 'max:3000'],
            'items_needed'     => ['nullable', 'string', 'max:3000'],
            'site_address'     => ['nullable', 'string', 'max:255'],
            'site_area_sqft'   => ['nullable', 'numeric', 'min:0'],
            'visit_date'       => ['nullable', 'date'],
            'start_date'       => ['nullable', 'date'],
            'end_date'         => ['nullable', 'date', 'after_or_equal:start_date'],
            'quoted_amount'    => ['nullable', 'numeric', 'min:0'],
            'advance_received' => ['nullable', 'numeric', 'min:0'],
            'status'           => [$partial ? 'sometimes' : 'nullable', Rule::in(LandscapeProject::STATUSES)],
            'notes'            => ['nullable', 'string', 'max:3000'],
        ];
        if ($partial) {
            $rules = array_map(fn ($r) => array_merge(['sometimes'], $r), $rules);
        }
        $data = $request->validate($rules, [
            'location_id.exists' => 'Choose a branch that is marked as a landscape division.',
        ]);

        if (! filled($data['customer_name'] ?? null) && filled($data['customer_id'] ?? null)) {
            $c = Customer::forCompany($companyId)->find($data['customer_id']);
            $data['customer_name'] = $c?->name;
            $data['customer_phone'] = $data['customer_phone'] ?? $c?->phone;
        }
        foreach (['plan_type' => 'none', 'quoted_amount' => 0, 'advance_received' => 0] as $k => $default) {
            if (! $partial || array_key_exists($k, $data)) {
                $data[$k] = $data[$k] ?? $default;
            }
        }
        foreach (['quoted_amount', 'advance_received'] as $k) {
            if (array_key_exists($k, $data)) {
                $data[$k] = (float) $data[$k];
            }
        }
        if (! $partial) {
            $data['status'] = $data['status'] ?? 'enquiry';
        }

        return $data;
    }

    private function nextNo(int|string $companyId): string
    {
        $n = LandscapeProject::forCompany($companyId)->count() + 1;
        do {
            $no = sprintf('LSP-%04d', $n++);
        } while (LandscapeProject::forCompany($companyId)->where('project_no', $no)->exists());

        return $no;
    }

    /** @return array<string, mixed> */
    /** Sum of the profit of completed jobs, or null when the user may not see profit. */
    private function totalProfit(Request $request, \Closure $scope): ?float
    {
        $user = $request->user();
        $projects = $scope(LandscapeProject::query())->where('status', 'completed')->get();
        $total = 0.0;
        $any = false;
        foreach ($projects as $p) {
            if (! $user->hasPermission('landscape.finance', $p->company_id)) {
                continue;
            }
            $any = true;
            $total += (float) (app(LandscapeWorkController::class)->report($p)['profit'] ?? 0);
        }

        return $any || $projects->isEmpty() && $user->hasPermission('landscape.finance', $this->company($request)->id) ? round($total, 2) : null;
    }

    private function row(LandscapeProject $p): array
    {
        $cover = collect($p->plan_files ?? [])->first(fn ($f) => preg_match('/\.(jpe?g|png|webp|gif)$/i', (string) ($f['name'] ?? $f['path'] ?? '')));

        return [
            'cover' => $cover['url'] ?? null, 'created_at' => optional($p->created_at)->toDateString(),
            'id' => $p->id, 'project_no' => $p->project_no, 'title' => $p->title,
            'company' => $p->relationLoaded('company') ? $p->company?->name : null,
            'location_id' => $p->location_id, 'location' => $p->location?->name,
            'customer_id' => $p->customer_id, 'customer_name' => $p->customer_name, 'customer_phone' => $p->customer_phone,
            'service_type' => $p->service_type, 'service' => LandscapeProject::SERVICES[$p->service_type] ?? $p->service_type,
            'site_address' => $p->site_address, 'site_area_sqft' => $p->site_area_sqft !== null ? (float) $p->site_area_sqft : null,
            'visit_date' => optional($p->visit_date)->toDateString(), 'start_date' => optional($p->start_date)->toDateString(), 'end_date' => optional($p->end_date)->toDateString(),
            'quoted_amount' => (float) $p->quoted_amount, 'advance_received' => (float) $p->advance_received,
            'balance' => round((float) $p->quoted_amount - (float) $p->advance_received, 2),
            'status' => $p->status, 'notes' => $p->notes,
            // The client said no to the latest quotation and nothing has replaced it.
            'rejected' => ! $p->approved_estimate_id
                && \App\Models\LandscapeEstimate::where('project_id', $p->id)->where('status', '!=', 'superseded')->orderByDesc('revision')->value('status') === 'rejected',
            'lead_source' => $p->lead_source, 'plan_type' => $p->plan_type ?: 'none', 'requirements' => $p->requirements, 'items_needed' => $p->items_needed,
            'plan_files' => array_values($p->plan_files ?? []),
        ];
    }

    private function allow(Request $request, string $permission): void
    {
        abort_unless($request->user()->hasPermission($permission, $this->company($request)->id), 403);
    }
}
