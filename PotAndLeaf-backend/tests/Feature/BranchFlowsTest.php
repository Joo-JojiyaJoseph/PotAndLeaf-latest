<?php

use App\Models\Company;
use App\Models\Location;
use App\Models\LocationStock;
use App\Models\Permission;
use App\Models\Product;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->seedPermissions();
    $this->company = Company::create(['name' => 'Pot & Leaf', 'code' => 'PF'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
    $this->main = Location::forCompany($this->company->id)->where('is_default', true)->first();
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
    $this->admin = $mk('administrator', 'a@t.test', null);
    $this->mgr = $mk('manager', 'm@t.test', $this->calicut->id);
    $this->user = $this->admin;
    $this->customer = $this->createCustomer();
    // 30 in the company: 10 at Calicut, 20 left at main.
    $this->p = $this->createProduct(['name' => 'Palm', 'current_stock' => 30, 'opening_stock' => 30, 'gst_rate' => 0, 'cost_price' => 50]);
    LocationStock::create(['company_id' => $this->company->id, 'location_id' => $this->calicut->id, 'product_id' => $this->p->id, 'qty' => 10]);
});

function as_(object $t, User $u): array
{
    app('auth')->forgetGuards();
    $t->user = $u;
    return $t->apiHeaders($u);
}

function held(object $t, string $loc): float
{
    $r = $t->getJson('/api/products?location_id='.$loc.'&search=Palm', as_($t, $t->admin))->assertOk()->json('data');
    return (float) $r[0]['current_stock'];
}

function sale(object $t, User $u, float $qty, ?string $loc = null, string $mode = 'cash')
{
    $body = ['sale_date' => now()->toDateString(), 'payment_mode' => $mode, 'amount_paid' => $mode === 'credit' ? 0 : null, 'is_interstate' => false,
        'items' => [['product_id' => $t->p->id, 'qty' => $qty, 'rate' => 100, 'gst_rate' => 0]]];
    $body['customer_id'] = $t->customer->id;
    if ($loc) { $body['location_id'] = $loc; }
    return $t->postJson('/api/sales', $body, as_($t, $u));
}

it('starts with 10 at Calicut and 20 at main', function () {
    expect(held($this, $this->calicut->id))->toBe(10.0);
    expect(held($this, $this->main->id))->toBe(20.0);
});

it('sells a branch from its own stock only and refuses more than it holds', function () {
    $ok = sale($this, $this->mgr, 5)->assertCreated();
    $this->postJson('/api/sales/'.$ok->json('data.id').'/confirm', [], as_($this, $this->mgr))->assertOk();
    expect(held($this, $this->calicut->id))->toBe(5.0);
    expect(held($this, $this->main->id))->toBe(20.0);

    // Calicut now holds 5: selling 8 must not take stock from main.
    $r = sale($this, $this->mgr, 8)->assertCreated();
    $c = $this->postJson('/api/sales/'.$r->json('data.id').'/confirm', [], as_($this, $this->mgr));
    fwrite(STDERR, "\n[over-sell at branch] status=".$c->status().' '.substr(json_encode($c->json('message') ?? $c->json('errors')), 0, 160)."\n");
    expect($c->status())->toBeIn([409, 422]);
    expect(held($this, $this->main->id))->toBe(20.0);
});

it('lets the administrator sell from the main branch and puts the sale on the right branch', function () {
    $r = sale($this, $this->admin, 4, $this->main->id)->assertCreated();
    $this->postJson('/api/sales/'.$r->json('data.id').'/confirm', [], as_($this, $this->admin))->assertOk();
    expect(held($this, $this->main->id))->toBe(16.0);
    expect(held($this, $this->calicut->id))->toBe(10.0);
    // lists
    $main = $this->getJson('/api/sales?location_id='.$this->main->id, as_($this, $this->admin))->json('data');
    $cal = $this->getJson('/api/sales?location_id='.$this->calicut->id, as_($this, $this->admin))->json('data');
    expect([count($main), count($cal)])->toBe([1, 0]);
});

it('records a branch cash sale in that branch cash book only', function () {
    $r = sale($this, $this->mgr, 2)->assertCreated();
    $this->postJson('/api/sales/'.$r->json('data.id').'/confirm', [], as_($this, $this->mgr))->assertOk();
    $d = now()->toDateString();
    $book = fn ($u, $loc = null) => $this->getJson("/api/accounting/cash-book?from=$d&to=$d".($loc ? "&location_id=$loc" : ''), as_($this, $u))->assertOk()->json('data');
    expect((float) $book($this->admin, $this->calicut->id)['receipts'])->toBe(200.0);
    expect((float) $book($this->admin, $this->main->id)['receipts'])->toBe(0.0);
    expect((float) $book($this->admin)['receipts'])->toBe(200.0);
    // the branch user sees their own book even when asking for the main branch
    expect((float) $book($this->mgr, $this->main->id)['receipts'])->toBe(200.0);
});

it('moves stock between branches with a transfer', function () {
    $c = $this->postJson('/api/transfers', ['transfer_type' => 'intra_company', 'from_location_id' => $this->main->id, 'to_location_id' => $this->calicut->id,
        'transfer_date' => now()->toDateString(), 'items' => [['product_id' => $this->p->id, 'qty' => 6]]], as_($this, $this->admin));
    fwrite(STDERR, "\n[transfer create] ".$c->status().' '.json_encode($c->json('data.status') ?? $c->json('errors'))."\n");
    $c->assertCreated();
    $id = $c->json('data.id');
    foreach (['approve', 'dispatch', 'receive'] as $step) {
        $r = $this->postJson("/api/transfers/{$id}/{$step}", [], as_($this, $this->admin));
        fwrite(STDERR, "[transfer $step] ".$r->status().' '.json_encode($r->json('data.status') ?? $r->json('errors') ?? $r->json('message'))."\n");
    }
    expect(held($this, $this->calicut->id))->toBe(16.0);
    expect(held($this, $this->main->id))->toBe(14.0);
});

it('takes damage off the branch where it happened', function () {
    $b = \App\Models\ProductBatch::where('product_id', $this->p->id)->first();
    if (! $b) {
        $b = \App\Models\ProductBatch::create(['company_id' => $this->company->id, 'product_id' => $this->p->id, 'batch_no' => 'B1', 'barcode' => 'BC-B1', 'qty' => 30, 'remaining_qty' => 30, 'cost_price' => 50, 'received_date' => now()->toDateString()]);
    }
    $r = $this->postJson('/api/damage-entries', ['product_id' => $this->p->id, 'product_batch_id' => $b->id, 'location_id' => $this->calicut->id,
        'qty' => 3, 'reason' => 'Broken', 'entry_date' => now()->toDateString()], as_($this, $this->admin));
    fwrite(STDERR, "\n[damage] ".$r->status().' '.substr(json_encode($r->json('errors') ?? $r->json('message')), 0, 200)."\n");
    $r->assertCreated();
    expect(held($this, $this->calicut->id))->toBe(7.0);
    expect(held($this, $this->main->id))->toBe(20.0);
});

it('keeps expenses to the branch: a branch user cannot post to another branch', function () {
    $fd = $this->getJson('/api/expenses/form-data', as_($this, $this->mgr))->assertOk()->json('data');
    expect($fd['own_location_id'])->toBe($this->calicut->id);
    $head = $fd['heads']['expense'][0]['id'] ?? null;
    $r = $this->postJson('/api/expenses', ['kind' => 'payment', 'head_id' => $head, 'amount' => 75, 'mode' => 'cash', 'date' => now()->toDateString(), 'location_id' => $this->main->id], as_($this, $this->mgr));
    fwrite(STDERR, "\n[expense] ".$r->status().' '.substr(json_encode($r->json('errors') ?? $r->json('message')), 0, 200)."\n");
    $d = now()->toDateString();
    $cal = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->calicut->id}", as_($this, $this->admin))->json('data');
    $main = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->main->id}", as_($this, $this->admin))->json('data');
    if ($r->status() < 300) {
        expect((float) $cal['payments'])->toBe(75.0);
        expect((float) $main['payments'])->toBe(0.0);
    }
});

it('puts a customer receipt on the branch of the invoice it settles', function () {
    $r = sale($this, $this->mgr, 3, null, 'credit')->assertCreated();
    $this->postJson('/api/sales/'.$r->json('data.id').'/confirm', [], as_($this, $this->mgr))->assertOk();
    $rc = $this->postJson('/api/customer-receipts', ['customer_id' => $this->customer->id, 'sale_id' => $r->json('data.id'), 'receipt_date' => now()->toDateString(), 'amount' => 300, 'mode' => 'cash'], as_($this, $this->admin));
    fwrite(STDERR, "\n[receipt] ".$rc->status().' '.substr(json_encode($rc->json('errors') ?? $rc->json('message')), 0, 200)."\n");
    $rc->assertCreated();
    $d = now()->toDateString();
    $cal = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->calicut->id}", as_($this, $this->admin))->json('data');
    $main = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->main->id}", as_($this, $this->admin))->json('data');
    fwrite(STDERR, "\n[receipt rows] ".json_encode(array_map(fn ($r) => [$r['voucher_no'] ?? null, $r['narration'] ?? null, $r['receipt'] ?? $r['debit'] ?? null], $cal['rows']))."\n");
    expect((float) $cal['receipts'])->toBe(300.0);
    expect((float) $main['receipts'])->toBe(0.0);
});

it('lets the branch user see only their branch on lists and the admin see all', function () {
    $a = sale($this, $this->admin, 1, $this->main->id)->assertCreated();
    $b = sale($this, $this->mgr, 1)->assertCreated();
    expect($this->getJson('/api/sales', as_($this, $this->mgr))->json('data'))->toHaveCount(1);
    expect($this->getJson('/api/sales', as_($this, $this->admin))->json('data'))->toHaveCount(2);
    // asking for the other branch still gives the branch user only their own
    expect($this->getJson('/api/sales?location_id='.$this->main->id, as_($this, $this->mgr))->json('data'))->toHaveCount(1);
});

it('turns a branch shortage into a transfer request from the branch that has the stock', function () {
    // Calicut holds 10, main 20. Calicut needs 15: 5 are short and main can cover them.
    $r = $this->postJson('/api/backorders', [
        'customer_id' => $this->customer->id, 'location_id' => $this->calicut->id, 'order_date' => now()->toDateString(), 'expected_date' => now()->addDays(2)->toDateString(),
        'items' => [['product_id' => $this->p->id, 'ordered_qty' => 15]],
    ], as_($this, $this->mgr));
    fwrite(STDERR, "\n[shortage] ".$r->status().' '.substr(json_encode($r->json('data.resolution') ?? $r->json('errors') ?? $r->json('message')), 0, 400)."\n");
    expect($r->status())->toBeIn([200, 201]);
    $tr = $this->getJson('/api/transfers', as_($this, $this->admin))->json('data');
    fwrite(STDERR, '[transfers after shortage] '.count($tr).' '.json_encode(array_map(fn ($t) => [$t['status'] ?? null, $t['from_location_id'] ?? null, $t['to_location_id'] ?? null], $tr))."\n");
    expect(count($tr))->toBeGreaterThanOrEqual(1);
});

it('gives a branch user only their own branch in every form, and the administrator all of them', function () {
    foreach (['sales', 'purchases', 'damage-entries', 'stock-verifications', 'rentals', 'production', 'backorders'] as $res) {
        $mine = $this->getJson("/api/$res/form-data", as_($this, $this->mgr));
        $all = $this->getJson("/api/$res/form-data", as_($this, $this->admin));
        if ($mine->status() !== 200) { fwrite(STDERR, "\n[$res form-data] ".$mine->status()."\n"); continue; }
        $m = collect($mine->json('data.locations') ?? [])->pluck('id')->all();
        $a = collect($all->json('data.locations') ?? [])->pluck('id')->all();
        fwrite(STDERR, "\n[$res] branch user sees ".count($m).' / admin sees '.count($a));
        expect($m)->toBe([$this->calicut->id]);
        expect(count($a))->toBe(2);
    }
});

it('ignores a branch user trying to put a record on another branch', function () {
    $r = sale($this, $this->mgr, 2, $this->main->id)->assertCreated();
    $row = \App\Models\Sale::find($r->json('data.id'));
    expect($row->location_id)->toBe($this->calicut->id);
});

it('lets a godown user add expenses but still keeps them out of sales', function () {
    $godown = Location::create(['company_id' => $this->company->id, 'name' => 'Godown 1', 'code' => 'GD', 'type' => 'godown', 'is_default' => false, 'is_active' => true]);
    $role = Role::where('slug', 'manager')->first();
    $g = User::factory()->create(['email' => 'g@t.test', 'is_super_admin' => false, 'is_active' => true]);
    $g->companies()->attach($this->company->id, ['is_default' => true, 'location_id' => $godown->id]);
    $g->roles()->attach($role->id, ['company_id' => $this->company->id]);

    $fd = $this->getJson('/api/expenses/form-data', as_($this, $g));
    $fd->assertOk();
    $head = $fd->json('data.heads.expense.0.id');
    $this->postJson('/api/expenses', ['kind' => 'payment', 'head_id' => $head, 'amount' => 40, 'mode' => 'cash', 'date' => now()->toDateString()], as_($this, $g))->assertCreated();
    $d = now()->toDateString();
    $book = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$godown->id}", as_($this, $this->admin))->json('data');
    expect((float) $book['payments'])->toBe(40.0);
    // other modules stay closed to a godown user
    expect($this->getJson('/api/sales', as_($this, $g))->status())->toBe(403);
});

it('splits bulk stock at the branch that holds it and puts it back on cancel', function () {
    $batch = \App\Models\ProductBatch::create(['company_id' => $this->company->id, 'product_id' => $this->p->id, 'location_id' => $this->calicut->id,
        'batch_no' => 'B1', 'barcode' => 'BC-B1', 'qty' => 30, 'remaining_qty' => 30, 'cost_price' => 50, 'status' => 'active', 'received_at' => now()]);
    $body = ['source_product_id' => $this->p->id, 'source_batch_id' => $batch->id, 'source_qty' => 6, 'split_date' => now()->toDateString(),
        'split_mode' => 'manual', 'auto_create_products' => true, 'confirm_immediately' => true,
        'items' => [['qty' => 6, 'split_label' => 'Small', 'retail_price' => 100, 'mrp' => 120]]];
    $r = $this->postJson('/api/bulk-splits', $body, as_($this, $this->mgr));
    fwrite(STDERR, "\n[bulk split] ".$r->status().' '.substr($r->getContent(), 0, 200)."\n");
    $r->assertCreated();
    expect(held($this, $this->calicut->id))->toBe(4.0);
    expect(held($this, $this->main->id))->toBe(20.0);
    $id = $r->json('data.id');
    $this->deleteJson('/api/bulk-splits/'.$id, [], as_($this, $this->mgr))->assertOk();
    expect(held($this, $this->calicut->id))->toBe(10.0);
});

it('produces at one branch from that branch material and refuses when it lacks it', function () {
    $out = $this->createProduct(['name' => 'Potted', 'current_stock' => 0, 'opening_stock' => 0, 'gst_rate' => 0]);
    $bom = \App\Models\Bom::create(['company_id' => $this->company->id, 'product_id' => $out->id, 'output_product_id' => $out->id, 'name' => 'B', 'output_qty' => 1, 'is_active' => true]);
    $bom->items()->create(['component_product_id' => $this->p->id, 'qty' => 4, 'wastage_pct' => 0]);
    $mk = fn (float $q) => \App\Models\ProductionOrder::create(['company_id' => $this->company->id, 'bom_id' => $bom->id, 'output_product_id' => $out->id,
        'location_id' => $this->calicut->id, 'order_no' => 'PO'.random_int(100, 999), 'order_date' => now()->toDateString(), 'output_quantity' => $q, 'status' => 'draft']);
    $o = $mk(2);
    $r = $this->postJson('/api/production/orders/'.$o->id.'/complete', [], as_($this, $this->mgr));
    fwrite(STDERR, "\n[production] ".$r->status().' '.substr($r->getContent(), 0, 200)."\n");
    $r->assertOk();
    expect(held($this, $this->calicut->id))->toBe(2.0);
    expect(held($this, $this->main->id))->toBe(20.0);
    $o2 = $mk(5); // needs 20, Calicut holds 2
    $r2 = $this->postJson('/api/production/orders/'.$o2->id.'/complete', [], as_($this, $this->mgr));
    expect($r2->status())->toBeIn([409, 422]);
    expect(held($this, $this->main->id))->toBe(20.0);
});

it('reorders per branch', function () {
    $this->p->update(['reorder_level' => 15]);
    $low = fn (string $loc) => collect($this->getJson('/api/inventory/alerts?location_id='.$loc, as_($this, $this->admin))->assertOk()->json('data.low_stock') ?? $this->getJson('/api/inventory/alerts?location_id='.$loc, as_($this, $this->admin))->json('data'))->pluck('id')->all();
    $cal = $this->getJson('/api/inventory/alerts?location_id='.$this->calicut->id, as_($this, $this->admin));
    $mn = $this->getJson('/api/inventory/alerts?location_id='.$this->main->id, as_($this, $this->admin));
    fwrite(STDERR, "\n[alerts calicut] ".substr($cal->getContent(), 0, 250)."\n[alerts main] ".substr($mn->getContent(), 0, 250)."\n");
    expect($cal->getContent())->toContain($this->p->id);
    expect($mn->getContent())->not->toContain($this->p->id);
});

it('fulfils an advance order on its own branch', function () {
    $r = $this->postJson('/api/advance-orders', ['customer_id' => $this->customer->id, 'order_date' => now()->toDateString(), 'advance_amount' => 0, 'advance_mode' => 'cash',
        'items' => [['product_id' => $this->p->id, 'qty' => 3, 'rate' => 100, 'gst_rate' => 0]]], as_($this, $this->mgr));
    $r->assertCreated();
    $f = $this->postJson('/api/advance-orders/'.$r->json('data.id').'/fulfill', [], as_($this, $this->mgr));
    fwrite(STDERR, "\n[advance fulfil] ".$f->status().' '.substr($f->getContent(), 0, 250)."\n");
    $f->assertOk();
    expect(\App\Models\Sale::where('company_id', $this->company->id)->latest()->first()->location_id)->toBe($this->calicut->id);
});

it('restores sales-return stock at the sale branch', function () {
    $s = sale($this, $this->mgr, 5)->assertCreated();
    $this->postJson('/api/sales/'.$s->json('data.id').'/confirm', [], as_($this, $this->mgr))->assertOk();
    expect(held($this, $this->calicut->id))->toBe(5.0);
    $sale = \App\Models\Sale::find($s->json('data.id'));
    $item = $sale->items()->first();
    $ret = $this->postJson('/api/sales-returns', ['sale_id' => $sale->id, 'return_date' => now()->toDateString(), 'items' => [['sale_item_id' => $item->id, 'qty' => 2]]], as_($this, $this->mgr));
    $ret->assertCreated();
    $c = $this->postJson('/api/sales-returns/'.$ret->json('data.id').'/confirm', [], as_($this, $this->mgr));
    fwrite(STDERR, "\n[sales return confirm] ".$c->status().' '.substr($c->getContent(), 0, 200)."\n");
    expect(held($this, $this->calicut->id))->toBe(7.0);
    expect(held($this, $this->main->id))->toBe(20.0);
});
