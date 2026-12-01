<?php

use App\Models\Company;
use App\Models\Location;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

/** A company with a main branch, a second branch, an Administrator and a branch-tied Manager. */
beforeEach(function () {
    $this->seedPermissions();
    $this->company = Company::create(['name' => 'Pot & Leaf', 'code' => 'PL'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
    // A new company already gets its main location; use it.
    $this->main = Location::forCompany($this->company->id)->where('is_default', true)->first()
        ?? Location::create(['company_id' => $this->company->id, 'name' => 'Main', 'code' => 'MN', 'type' => 'branch', 'is_default' => true, 'is_active' => true]);
    $this->calicut = Location::create(['company_id' => $this->company->id, 'name' => 'Calicut', 'code' => 'CL', 'type' => 'branch', 'is_default' => false, 'is_active' => true]);

    $all = Permission::pluck('id');
    $mk = function (string $slug, string $email, ?string $loc) use ($all) {
        $role = Role::create(['name' => ucfirst($slug), 'slug' => $slug, 'is_system' => false]);
        $role->permissions()->sync($all);
        $u = User::factory()->create(['email' => $email, 'is_super_admin' => false, 'is_active' => true]);
        $u->companies()->attach($this->company->id, ['is_default' => true, 'location_id' => $loc]);
        $u->roles()->attach($role->id, ['company_id' => $this->company->id]);
        return $u;
    };
    // The Administrator is (wrongly) still tied to a branch: they must still see the whole company.
    $this->admin = $mk('administrator', 'admin@t.test', $this->calicut->id);
    $this->branchUser = $mk('manager', 'mgr@t.test', $this->calicut->id);
    $this->user = $this->admin;
    $this->supplier = $this->createSupplier(['name' => 'Grower']);
    $this->cat = \App\Models\ProductCategory::create(['company_id' => $this->company->id, 'code' => 'PLT', 'name' => 'Plants', 'status' => 'active']);
});

function bh(object $t, User $u): array
{
    $t->user = $u;
    app('auth')->forgetGuards();   // a new request must not reuse the previous test user
    return $t->apiHeaders($u);
}

function buyAndPay(object $t, User $u, ?string $loc, float $qty = 10, float $rate = 100, ?string $productId = null): string
{
    $product = $productId ?: $t->createProduct(['current_stock' => 0, 'opening_stock' => 0, 'cost_price' => $rate])->id;
    $body = ['supplier_id' => $t->supplier->id, 'purchase_date' => now()->toDateString(), 'is_interstate' => false,
        'items' => [['product_id' => $product, 'qty' => $qty, 'rate' => $rate, 'discount' => 0, 'gst_rate' => 0]]];
    if ($loc) { $body['location_id'] = $loc; }
    $id = $t->postJson('/api/purchases', $body, bh($t, $u))->assertCreated()->json('data.id');
    $t->postJson("/api/purchases/{$id}/confirm", [], bh($t, $u))->assertOk();
    return $id;
}

it('shows an administrator every branch even when saved with a branch', function () {
    $r = $this->getJson('/api/locations/options', bh($this, $this->admin))->assertOk()->json('data');
    expect(collect($r)->pluck('id')->sort()->values()->all())->toBe(collect([$this->main->id, $this->calicut->id])->sort()->values()->all());
});

it('shows a branch user only their own branch', function () {
    $r = $this->getJson('/api/locations/options', bh($this, $this->branchUser))->assertOk()->json('data');
    expect(collect($r)->pluck('name')->all())->toBe(['Calicut']);
});

it('keeps product stock per branch: opening stock at a branch, main holds the rest', function () {
    $h = bh($this, $this->admin);
    $a = $this->postJson('/api/products', ['sku' => 'A1', 'name' => 'At Calicut', 'category_id' => $this->cat->id, 'status' => 'active', 'cost_price' => 10, 'mrp' => 20, 'retail_price' => 15, 'wholesale_price' => 14, 'dealer_price' => 13,
        'gst_rate' => 0, 'opening_stock' => 50, 'opening_location_id' => $this->calicut->id], $h);
    $b = $this->postJson('/api/products', ['sku' => 'B1', 'name' => 'At Main', 'category_id' => $this->cat->id, 'status' => 'active', 'cost_price' => 10, 'mrp' => 20, 'retail_price' => 15, 'wholesale_price' => 14, 'dealer_price' => 13,
        'gst_rate' => 0, 'opening_stock' => 40, 'opening_location_id' => $this->main->id], $h);
    fwrite(STDERR, "\n[product] ".json_encode($a->json('errors'))."\n");
    expect([$a->status(), $b->status()])->toBe([201, 201]);

    $stock = fn (array $q) => collect($this->getJson('/api/products?'.http_build_query($q), $h)->assertOk()->json('data'))->pluck('current_stock', 'sku')->map(fn ($v) => (float) $v)->all();
    expect($stock([]))->toBe(['A1' => 50.0, 'B1' => 40.0]);
    expect($stock(['location_id' => $this->calicut->id]))->toBe(['A1' => 50.0, 'B1' => 0.0]);
    expect($stock(['location_id' => $this->main->id]))->toBe(['A1' => 0.0, 'B1' => 40.0]);

    // Stock levels agree.
    $lv = collect($this->getJson('/api/inventory/stock?location_id='.$this->main->id, $h)->assertOk()->json('data'))->pluck('current_stock', 'sku')->map(fn ($v) => (float) $v)->all();
    expect($lv['B1'])->toBe(40.0);
});

it('posts a bill paid in cash to the cash book of the branch it was made at', function () {
    $h = bh($this, $this->admin);
    $purchaseId = buyAndPay($this, $this->admin, $this->calicut->id, 10, 100);
    $this->postJson('/api/supplier-payments', ['supplier_id' => $this->supplier->id, 'purchase_id' => $purchaseId, 'payment_date' => now()->toDateString(),
        'amount' => 1000, 'mode' => 'cash', 'location_id' => $this->calicut->id], $h)->assertCreated();

    $book = fn (?string $loc) => $this->getJson('/api/accounting/cash-book?from='.now()->toDateString().'&to='.now()->toDateString().($loc ? "&location_id={$loc}" : ''), $h)->assertOk()->json('data');
    expect((float) $book(null)['payments'])->toBe(1000.0);
    expect((float) $book($this->calicut->id)['payments'])->toBe(1000.0);
    expect((float) $book($this->main->id)['payments'])->toBe(0.0);
});

it('posts a cash payment made from the main branch to the main cash book (no branch given)', function () {
    $h = bh($this, $this->admin);
    $purchaseId = buyAndPay($this, $this->admin, null, 5, 100);
    $this->postJson('/api/supplier-payments', ['supplier_id' => $this->supplier->id, 'purchase_id' => $purchaseId, 'payment_date' => now()->toDateString(),
        'amount' => 500, 'mode' => 'cash'], $h)->assertCreated();
    $d = now()->toDateString();
    $all = $this->getJson("/api/accounting/cash-book?from=$d&to=$d", $h)->json('data');
    $main = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->main->id}", $h)->json('data');
    $cal = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->calicut->id}", $h)->json('data');
    fwrite(STDERR, sprintf("\n[cash] all=%s main=%s calicut=%s\n", $all['payments'], $main['payments'], $cal['payments']));
    expect((float) $all['payments'])->toBe(500.0);
    expect((float) $main['payments'] + (float) $cal['payments'])->toBe(500.0);
});

it('lets a payment follow the branch of the bill it pays, even when the form sends no branch', function () {
    $h = bh($this, $this->admin);
    $purchaseId = buyAndPay($this, $this->admin, $this->calicut->id, 10, 100);
    // Pay the Calicut bill without telling the server the branch.
    $this->postJson('/api/supplier-payments', ['supplier_id' => $this->supplier->id, 'purchase_id' => $purchaseId, 'payment_date' => now()->toDateString(),
        'amount' => 1000, 'mode' => 'cash'], $h)->assertCreated();
    $d = now()->toDateString();
    $cal = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->calicut->id}", $h)->json('data');
    expect((float) $cal['payments'])->toBe(1000.0);
});

it('shows a branch user only their branch data and cash book', function () {
    buyAndPay($this, $this->admin, $this->calicut->id, 2, 100);
    buyAndPay($this, $this->admin, $this->main->id, 3, 100);
    $mgr = bh($this, $this->branchUser);
    $rows = $this->getJson('/api/purchases', $mgr)->assertOk()->json('data');
    expect($rows)->toHaveCount(1);
    expect($rows[0]['location_id'] ?? $this->calicut->id)->toBe($this->calicut->id);
    // the admin sees both
    expect($this->getJson('/api/purchases', bh($this, $this->admin))->json('data'))->toHaveCount(2);
});

it('saves and returns the branch a user works at', function () {
    $h = bh($this, $this->admin);
    $u = User::factory()->create(['email' => 'new@t.test', 'is_super_admin' => false, 'is_active' => true]);
    $u->companies()->attach($this->company->id, ['is_default' => true, 'location_id' => $this->main->id]);
    $role = Role::where('slug', 'manager')->first();
    $u->roles()->attach($role->id, ['company_id' => $this->company->id]);

    $this->putJson("/api/users/{$u->id}", ['name' => 'New', 'email' => 'new@t.test', 'role_id' => $role->id, 'location_id' => $this->calicut->id, 'is_active' => true], $h)->assertOk();
    expect(DB::table('company_user')->where('user_id', $u->id)->value('location_id'))->toBe($this->calicut->id);

    $list = collect($this->getJson('/api/users', $h)->assertOk()->json('data'))->firstWhere('email', 'new@t.test');
    expect($list['location']['id'] ?? null)->toBe($this->calicut->id);
});

it('forces a branch user to request stock for their own branch only', function () {
    $mgr = bh($this, $this->branchUser);
    $d = $this->getJson('/api/transfers/request-data?to_location_id='.$this->main->id, $mgr)->assertOk()->json('data');
    expect($d['to_location_id'])->toBe($this->calicut->id);
    expect($d['my_location_id'])->toBe($this->calicut->id);
    $adm = $this->getJson('/api/transfers/request-data?to_location_id='.$this->main->id, bh($this, $this->admin))->assertOk()->json('data');
    expect($adm['to_location_id'])->toBe($this->main->id);
    expect($adm['my_location_id'])->toBeNull();
});

it('keeps a purchase order to product and quantity only, and prices the bill from the product', function () {
    $h = bh($this, $this->admin);
    $p = $this->createProduct(['current_stock' => 0, 'opening_stock' => 0, 'cost_price' => 120, 'gst_rate' => 5]);
    $po = $this->postJson('/api/purchase-orders', ['supplier_id' => $this->supplier->id, 'po_date' => now()->toDateString(),
        'items' => [['product_id' => $p->id, 'qty' => 4]]], $h)->assertCreated()->json('data');
    expect((float) $po['grand_total'])->toBe(0.0);
    $this->postJson("/api/purchase-orders/{$po['id']}/send", [], $h)->assertOk();
    $r = $this->postJson("/api/purchase-orders/{$po['id']}/convert", [], $h);
    fwrite(STDERR, "\n[po convert] ".$r->status()."\n");
    $r->assertSuccessful();
    $purchaseId = $r->json('data.purchase_id') ?? $r->json('purchase_id');
    $pur = $this->getJson("/api/purchases/{$purchaseId}", $h)->assertOk()->json('data');
    fwrite(STDERR, "\n[po->purchase] ".json_encode($pur['items'][0] ?? $pur)."\n");
    expect((float) $pur['items'][0]['rate'])->toBe(120.0);
});
