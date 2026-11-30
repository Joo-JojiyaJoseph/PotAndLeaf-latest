<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ProductBrand;
use App\Models\ProductCategory;
use App\Models\ProductUnit;
use App\Support\Api\ApiResponse;
use App\Support\Api\ResolvesFilterCompany;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * One controller for the product master lists (categories, units).
 * Each is company-scoped; the {type} segment selects which.
 */
class MasterDataController extends Controller
{
    use ApiResponse, ResolvesFilterCompany;

    private const TYPES = [
        'categories' => [ProductCategory::class, ['name', 'code', 'description', 'care_guide_en', 'care_guide_ml', 'parent_id', 'status'], true],
        'brands'     => [ProductBrand::class, ['name', 'code', 'description', 'status'], false],
        'units'      => [ProductUnit::class, ['name', 'code', 'short_name', 'description', 'status'], false],
    ];

    public function index(Request $request, string $type): JsonResponse
    {
        [$model, , $hasParent] = $this->resolve($type);
        $companyId = $this->listCompanyId($request);
        $headerCompanyId = $this->companyId($request);

        if ($type === 'categories') {
            $this->allowCategoryAccess($request, $headerCompanyId, 'view');
        } else {
            $this->allow($request, "{$type}.view", $headerCompanyId);
        }

        $rows = $model::query()
            ->when($companyId !== null, fn ($q) => $q->where('company_id', $companyId))
            ->orderBy('name')
            ->get();
        $parents = $hasParent
            ? $rows->whereNull('parent_id')->pluck('name', 'id')
            : collect();

        return $this->ok($rows->map(fn ($r) => $this->present($r, $type, $parents))->values());
    }

    /** One category or subcategory: its details, subcategories and the products under it. */
    public function showCategory(Request $request, string $id): JsonResponse
    {
        $companyId = $this->companyId($request);
        $this->allowCategoryAccess($request, $companyId, 'view');

        $cat = ProductCategory::query()->where('company_id', $companyId)->whereKey($id)->firstOrFail();
        $parent = $cat->parent_id ? ProductCategory::query()->whereKey($cat->parent_id)->first(['id', 'name']) : null;
        $children = ProductCategory::query()->where('company_id', $companyId)->where('parent_id', $cat->id)->orderBy('name')->get();
        $ids = $children->pluck('id')->prepend($cat->id);
        $counts = \App\Models\Product::query()->where('company_id', $companyId)->whereIn('category_id', $ids)
            ->selectRaw('category_id, COUNT(*) as n')->groupBy('category_id')->pluck('n', 'category_id');
        $products = \App\Models\Product::query()->where('company_id', $companyId)->whereIn('category_id', $ids)
            ->with('category:id,name,parent_id')->orderBy('name')->limit(200)
            ->get(['id', 'sku', 'name', 'category_id', 'retail_price', 'current_stock', 'status']);

        return $this->ok($this->present($cat, 'categories', collect($parent ? [$parent->id => $parent->name] : [])) + [
            'parent' => $parent ? ['id' => $parent->id, 'name' => $parent->name] : null,
            'subcategories' => $children->map(fn ($c) => [
                'id' => $c->id, 'name' => $c->name, 'code' => $c->code, 'status' => $c->status, 'product_count' => (int) ($counts[$c->id] ?? 0),
            ])->values(),
            'product_count' => (int) $counts->sum(),
            'products' => $products->map(fn ($p) => [
                'id' => $p->id, 'sku' => $p->sku, 'name' => $p->name, 'status' => $p->status,
                'subcategory' => $p->category?->parent_id ? $p->category->name : null,
                'retail_price' => (float) $p->retail_price, 'current_stock' => (float) $p->current_stock,
            ])->values(),
        ]);
    }

    public function store(Request $request, string $type): JsonResponse
    {
        [$model, , $hasParent] = $this->resolve($type);
        $companyId = $this->companyId($request);

        $data = $this->validated($request, $type, $companyId, $hasParent, null);

        if ($type === 'categories') {
            $this->allow($request, $this->categoryPerm($data['parent_id'] ?? null).'.create', $companyId);
        } else {
            $this->allow($request, "{$type}.create", $companyId);
        }

        if (empty($data['code'])) {
            $data['code'] = $this->nextCode($model, $companyId, $type, $data['parent_id'] ?? null);
        }
        $row = $model::create($data + ['company_id' => $companyId]);

        return $this->created($this->present($row, $type, collect()), ucfirst(rtrim($type, 's')).' created.');
    }

    public function update(Request $request, string $type, string $id): JsonResponse
    {
        [$model, , $hasParent] = $this->resolve($type);
        $companyId = $this->companyId($request);

        $row = $model::where('company_id', $companyId)->findOrFail($id);

        if ($type === 'categories') {
            $this->allow($request, $this->categoryPerm($row->parent_id).'.update', $companyId);
        } else {
            $this->allow($request, "{$type}.update", $companyId);
        }

        $data = $this->validated($request, $type, $companyId, $hasParent, $id);
        unset($data['code']);

        if ($request->user()->is_super_admin && $request->filled('company_id')) {
            $targetCompanyId = $request->input('company_id');
            if ((string) $targetCompanyId !== (string) $companyId) {
                $this->assertMovableToCompany($type, $row);
                $data['company_id'] = $targetCompanyId;
                $request->validate([
                    'company_id' => ['required', 'integer', Rule::exists('companies', 'id')],
                ]);
            }
        }

        $row->update($data);

        return $this->ok($this->present($row->refresh(), $type, collect()), 'Updated.');
    }

    private function assertMovableToCompany(string $type, $row): void
    {
        if ($type === 'categories') {
            $count = \App\Models\Product::query()->where('category_id', $row->id)->count();
            abort_if($count > 0, 422, 'Cannot change company — products are linked to this category.');
        }
    }

    public function destroy(Request $request, string $type, string $id): JsonResponse
    {
        [$model] = $this->resolve($type);
        $companyId = $this->companyId($request);

        $row = $model::where('company_id', $companyId)->findOrFail($id);

        if ($type === 'categories') {
            $this->allow($request, $this->categoryPerm($row->parent_id).'.delete', $companyId);
        } else {
            $this->allow($request, "{$type}.delete", $companyId);
        }

        $label = match ($type) { 'categories' => $row->parent_id ? 'subcategory' : 'category', 'units' => 'unit', default => 'brand' };
        $links = match ($type) { 'categories' => ['category_id', 'subcategory_id'], 'units' => ['unit_id', 'base_unit_id'], default => ['brand_id'] };
        \App\Support\Deletion\InUseGuard::assertUnused($label.' "'.$row->name.'"', $row->getTable(), (string) $row->id, fn ($c) => in_array($c, $links, true), [], $type === 'categories' ? ['parent_id'] : []);
        $row->delete();

        return $this->message('Deleted.');
    }

    private function validated(Request $request, string $type, int|string $companyId, bool $hasParent, ?string $id): array
    {
        $table = match ($type) {
            'categories' => 'product_categories',
            'brands'     => 'product_brands',
            'units'      => 'product_units',
            default      => abort(404),
        };

        $rules = [
            'name'        => [
                'required', 'string', 'max:150',
                Rule::unique($table, 'name')->where('company_id', $companyId)->ignore($id),
            ],
            'code'        => [
                'nullable', 'string', 'max:50',
                Rule::unique($table, 'code')->where('company_id', $companyId)->ignore($id),
            ],
            'description' => ['nullable', 'string', 'max:1000'],
            'status'      => ['nullable', 'in:active,inactive'],
            'company_id'  => ['sometimes', 'integer', Rule::exists('companies', 'id')],
        ];
        if ($type === 'categories') {
            $rules['care_guide_en'] = ['nullable', 'string', 'max:3000'];
            $rules['care_guide_ml'] = ['nullable', 'string', 'max:3000'];
        }
        if ($type === 'units') {
            $rules['short_name'] = ['nullable', 'string', 'max:20'];
        }
        if ($hasParent) {
            $rules['parent_id'] = [
                'nullable', 'uuid',
                Rule::exists('product_categories', 'id')->where('company_id', $companyId)->whereNull('parent_id'),
            ];
        }
        $data = $request->validate($rules, [
            'name.required'  => 'Name is required.',
            'name.unique'    => 'This name already exists for this company.',
            'code.unique'    => 'This code already exists for this company.',
        ]);
        $data['status'] ??= 'active';
        if ($hasParent && ($data['parent_id'] ?? null) === $id) {
            $data['parent_id'] = null;
        }

        if ($hasParent && filled($data['parent_id'] ?? null)) {
            $parent = ProductCategory::query()->where('company_id', $companyId)->whereKey($data['parent_id'])->first();
            $keepingExisting = $id && $parent && (string) $parent->id === (string) ProductCategory::query()->whereKey($id)->value('parent_id');
            if (! $parent || ($parent->status !== 'active' && ! $keepingExisting)) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'parent_id' => 'Choose an active parent category.',
                ]);
            }
        }

        return $data;
    }

    private function categoryPerm(?string $parentId): string
    {
        return filled($parentId) ? 'subcategories' : 'categories';
    }

    private function allowCategoryAccess(Request $request, int|string $companyId, string $action): void
    {
        if ($request->user()->is_super_admin) {
            return;
        }

        abort_unless(
            $request->user()->hasPermission("categories.{$action}", $companyId)
            || $request->user()->hasPermission("subcategories.{$action}", $companyId),
            403
        );
    }

    private function nextCode(string $modelClass, int|string $companyId, string $type, ?string $parentId): string
    {
        $prefix = match ($type) {
            'categories' => $parentId ? 'SUB' : 'CAT',
            'units'      => 'UNIT',
            'brands'     => 'BRD',
            default      => 'MST',
        };
        return \App\Support\Numbering\DocumentNumber::next($modelClass::query()->where('company_id', $companyId), 'code', $prefix.'-', 4);
    }

    private function present($r, string $type, $parents): array
    {
        $out = [
            'id'          => $r->id,
            'company_id'  => $r->company_id,
            'name'        => $r->name,
            'code'        => $r->code,
            'description' => $r->description,
            'status'      => $r->status,
        ];
        if ($type === 'units') {
            $out['short_name'] = $r->short_name;
        }
        if ($type === 'categories') {
            $out['care_guide_en'] = $r->care_guide_en;
            $out['care_guide_ml'] = $r->care_guide_ml;
            $out['parent_id'] = $r->parent_id;
            $out['parent_name'] = $r->parent_id ? ($parents[$r->parent_id] ?? null) : null;
        }

        return $out;
    }

    private function resolve(string $type): array
    {
        abort_unless(array_key_exists($type, self::TYPES), 404, 'Unknown master type.');

        return self::TYPES[$type];
    }

    private function companyId(Request $request)
    {
        return $request->attributes->get('company')->id;
    }

    private function allow(Request $request, string $permission, int|string $companyId): void
    {
        abort_unless($request->user()->hasPermission($permission, $companyId), 403);
    }
}
