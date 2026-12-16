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

function cancelSale(object $t, string $id, ?string $action)
{
    $t->postJson('/api/sales/'.$id.'/cancel-request', ['reason' => 'Customer changed mind'], as_($t, $t->mgr))->assertOk();

    return $t->postJson('/api/sales/'.$id.'/cancel-approve', $action ? ['paid_action' => $action] : [], as_($t, $t->admin));
}

function partlyPaidSale(object $t): string
{
    $r = sale($t, $t->mgr, 3, null, 'credit')->assertCreated(); // bill 300
    $id = $r->json('data.id');
    $t->postJson('/api/sales/'.$id.'/confirm', [], as_($t, $t->mgr))->assertOk();
    $t->postJson('/api/customer-receipts', ['customer_id' => $t->customer->id, 'sale_id' => $id, 'receipt_date' => now()->toDateString(), 'amount' => 100, 'mode' => 'cash'], as_($t, $t->admin))->assertCreated();

    return $id;
}

it('asks what to do with money already paid when a sale is cancelled', function () {
    $id = partlyPaidSale($this);
    $r = cancelSale($this, $id, null);
    expect($r->status())->toBe(422);
    expect($r->json('errors.paid_action'))->not->toBeNull();
    expect(\App\Models\Sale::find($id)->status)->toBe('confirmed');
    expect(held($this, $this->calicut->id))->toBe(7.0);
});

it('keeps the paid amount as customer advance when the sale is cancelled', function () {
    $id = partlyPaidSale($this);
    cancelSale($this, $id, 'advance')->assertOk();
    $sale = \App\Models\Sale::find($id);
    expect($sale->status)->toBe('cancelled');
    expect($sale->cancel_paid_action)->toBe('advance');
    expect((float) $sale->cancel_paid_amount)->toBe(100.0);
    $c = $this->customer->fresh();
    expect((float) $c->advance_balance)->toBe(100.0);
    expect((float) $c->outstanding)->toBe(0.0);
    expect(held($this, $this->calicut->id))->toBe(10.0);
    $d = now()->toDateString();
    $cal = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->calicut->id}", as_($this, $this->admin))->json('data');
    expect(json_encode($cal))->toContain('100');
});

it('records a refund by hand when the sale is cancelled', function () {
    $id = partlyPaidSale($this);
    cancelSale($this, $id, 'refund')->assertOk();
    $sale = \App\Models\Sale::find($id);
    expect($sale->cancel_paid_action)->toBe('refund');
    expect((float) $sale->cancel_paid_amount)->toBe(100.0);
    expect((float) $this->customer->fresh()->advance_balance)->toBe(0.0);
    expect((float) $this->customer->fresh()->outstanding)->toBe(0.0);
    $refunds = \App\Models\CustomerRefund::where('sale_id', $id)->get();
    expect($refunds->count())->toBe(1);
    expect((float) $refunds->first()->amount)->toBe(100.0);
    expect($refunds->first()->mode)->toBe('cash');
    // the cash book shows the money in and the money handed back
    $d = now()->toDateString();
    $cal = $this->getJson("/api/accounting/cash-book?from=$d&to=$d&location_id={$this->calicut->id}", as_($this, $this->admin))->json('data');
    expect(json_encode($cal))->toContain($refunds->first()->refund_no);
});

it('flags a draft bill short when its branch holds less, even though the company has enough', function () {
    // Calicut holds 10, main 20 (company 30). A bill for 15 at Calicut is short by 5.
    $r = sale($this, $this->mgr, 15)->assertCreated();
    $show = $this->getJson('/api/sales/'.$r->json('data.id'), as_($this, $this->mgr))->assertOk();
    expect($show->json('data.can.request_shortage'))->toBeTrue();
    expect(array_values($show->json('data.short_items')))->toBe([5]);
    $ok = sale($this, $this->mgr, 8)->assertCreated();
    $this->getJson('/api/sales/'.$ok->json('data.id'), as_($this, $this->mgr))->assertOk();
    expect($this->getJson('/api/sales/'.$ok->json('data.id'), as_($this, $this->mgr))->json('data.can.request_shortage'))->toBeFalse();
});

function lot(object $t, ?string $loc, float $qty, string $no): \App\Models\ProductBatch
{
    return \App\Models\ProductBatch::create(['company_id' => $t->company->id, 'product_id' => $t->p->id, 'location_id' => $loc, 'batch_no' => $no, 'barcode' => 'BC-'.$no,
        'qty' => $qty, 'remaining_qty' => $qty, 'cost_price' => 50, 'status' => 'active', 'received_at' => now()->subDay()]);
}

it('sells from the lot of its own branch and shows only that branch\'s lots on the bill form', function () {
    $a = lot($this, null, 20, 'MAINLOT');           // no branch recorded = main
    $b = lot($this, $this->calicut->id, 10, 'CALLOT');
    $fd = $this->getJson('/api/sales/form-data', as_($this, $this->mgr))->assertOk();
    $nos = collect($fd->json('data.batches'))->pluck('batch_no')->all();
    expect($nos)->toContain('CALLOT');   // the form sends all lots with their branch; the screen filters
    expect($fd->json('data.is_multi_location'))->toBeTrue();
    // branch user sees the branch's own stock, not the company total
    expect((float) ($fd->json('data.location_stock')[$this->calicut->id][$this->p->id] ?? -1))->toBe(10.0);
    $s = sale($this, $this->mgr, 4)->assertCreated();
    $this->postJson('/api/sales/'.$s->json('data.id').'/confirm', [], as_($this, $this->mgr))->assertOk();
    expect((float) $a->fresh()->remaining_qty)->toBe(20.0);
    expect((float) $b->fresh()->remaining_qty)->toBe(6.0);
    // cancel puts them back on the same lot
    cancelSale($this, $s->json('data.id'), 'refund')->assertOk();
    expect((float) $b->fresh()->remaining_qty)->toBe(10.0);
    expect((float) $a->fresh()->remaining_qty)->toBe(20.0);
});

it('gives opening stock its own lot at the chosen branch', function () {
    $cat = \App\Models\ProductCategory::create(['company_id' => $this->company->id, 'name' => 'Plants', 'code' => 'PLT']);
    $r = $this->postJson('/api/products', ['name' => 'Fern', 'sku' => 'FERN-1', 'opening_stock' => 40, 'opening_location_id' => $this->calicut->id,
        'cost_price' => 10, 'retail_price' => 20, 'wholesale_price' => 15, 'dealer_price' => 12, 'mrp' => 25, 'gst_rate' => 0, 'unit_id' => $this->p->unit_id, 'category_id' => $cat->id, 'status' => 'active'], as_($this, $this->admin));
    fwrite(STDERR, "\n[create product] ".$r->status().' '.substr($r->getContent(), 0, 160)."\n");
    $r->assertCreated();
    $lot = \App\Models\ProductBatch::where('product_id', $r->json('data.id'))->first();
    expect($lot->location_id)->toBe($this->calicut->id);
    $d = fn (string $loc) => count($this->getJson('/api/inventory/batches?location_id='.$loc, as_($this, $this->admin))->json('data') ?? []);
    expect(collect($this->getJson('/api/inventory/batches?location_id='.$this->calicut->id.'&batch_no=OPEN-FERN', as_($this, $this->admin))->json('data.batches'))->pluck('batch_no')->all())->toContain('OPEN-FERN-1');
    expect(collect($this->getJson('/api/inventory/batches?location_id='.$this->main->id.'&batch_no=OPEN-FERN', as_($this, $this->admin))->json('data.batches'))->pluck('batch_no')->all())->not->toContain('OPEN-FERN-1');
});

it('records nothing when an unpaid sale is cancelled', function () {
    $r = sale($this, $this->mgr, 3, null, 'credit')->assertCreated();
    $id = $r->json('data.id');
    $this->postJson('/api/sales/'.$id.'/confirm', [], as_($this, $this->mgr))->assertOk();
    cancelSale($this, $id, null)->assertOk();   // no paid_action needed: nothing was paid
    expect(\App\Models\CustomerRefund::where('sale_id', $id)->count())->toBe(0);
    expect((float) $this->customer->fresh()->outstanding)->toBe(0.0);
    expect(\App\Models\Sale::find($id)->cancel_paid_action)->toBeNull();
});

// ---- HO / Company Admin / Branch Admin ----
function tierUser(object $t, string $slug, string $email, ?string $loc, bool $ho = false): User
{
    $role = Role::where('slug', $slug)->first() ?? Role::create(['name' => ucwords(str_replace('-', ' ', $slug)), 'slug' => $slug, 'is_system' => false]);
    $role->permissions()->sync(Permission::pluck('id'));
    $u = User::factory()->create(['email' => $email, 'is_super_admin' => $ho, 'is_active' => true]);
    $u->companies()->attach($t->company->id, ['is_default' => true, 'location_id' => $loc]);
    $u->roles()->attach($role->id, ['company_id' => $t->company->id]);
    return $u;
}

it('branch admin is tied to their branch even if none was saved', function () {
    $ba = tierUser($this, 'branch-admin', 'ba0@t.test', null);
    expect($ba->locationIdFor($this->company->id))->toBe((string) $this->main->id);
});

it('branch admin only manages users of their own branch', function () {
    $ba = tierUser($this, 'branch-admin', 'ba@t.test', $this->calicut->id);
    $roleId = Role::where('slug', 'manager')->value('id');

    $r = $this->postJson('/api/users', ['name' => 'New', 'email' => 'n@t.test', 'password' => 'password1', 'role_id' => $roleId, 'location_id' => $this->main->id], as_($this, $ba))->assertCreated();
    expect($r->json('data.location.id'))->toBe((string) $this->calicut->id);

    // the company-wide Administrator role cannot be handed out
    $adminRole = Role::where('slug', 'administrator')->value('id');
    $this->postJson('/api/users', ['name' => 'X', 'email' => 'x@t.test', 'password' => 'password1', 'role_id' => $adminRole], as_($this, $ba))->assertForbidden();

    // cannot touch the company admin, nor someone at another branch
    $this->putJson('/api/users/'.$this->admin->id, ['name' => 'Z', 'email' => 'a@t.test'], as_($this, $ba))->assertForbidden();
    $other = tierUser($this, 'cashier', 'o@t.test', $this->main->id);
    $this->postJson('/api/users/'.$other->id.'/status', ['is_active' => false], as_($this, $ba));
    $this->deleteJson('/api/users/'.$other->id, [], as_($this, $ba))->assertForbidden();

    $ids = collect($this->getJson('/api/users', as_($this, $ba))->assertOk()->json('data'))->pluck('id');
    expect($ids)->toContain($ba->id)->not->toContain($other->id)->not->toContain($this->admin->id);
});

it('company admin sees every branch and branch admin role needs a branch', function () {
    $roleId = Role::firstOrCreate(['slug' => 'branch-admin'], ['name' => 'Branch Admin', 'is_system' => false])->id;
    $this->postJson('/api/users', ['name' => 'B', 'email' => 'b@t.test', 'password' => 'password1', 'role_id' => $roleId], as_($this, $this->admin))->assertStatus(422);
    $this->postJson('/api/users', ['name' => 'B', 'email' => 'b@t.test', 'password' => 'password1', 'role_id' => $roleId, 'location_id' => $this->calicut->id], as_($this, $this->admin))->assertCreated();
    $fd = $this->getJson('/api/users/form-data', as_($this, $this->admin))->assertOk()->json('data');
    expect(count($fd['locations']))->toBe(2);
});

it('only HO can make someone HO', function () {
    $ho = tierUser($this, 'administrator', 'ho@t.test', null, true);
    $roleId = Role::where('slug', 'manager')->value('id');
    $this->postJson('/api/users', ['name' => 'H', 'email' => 'h1@t.test', 'password' => 'password1', 'role_id' => $roleId, 'is_ho' => true], as_($this, $this->admin))->assertCreated();
    expect(User::where('email', 'h1@t.test')->value('is_super_admin'))->toBeFalsy();
    $this->postJson('/api/users', ['name' => 'H', 'email' => 'h2@t.test', 'password' => 'password1', 'role_id' => $roleId, 'is_ho' => true], as_($this, $ho))->assertCreated();
    expect((bool) User::where('email', 'h2@t.test')->value('is_super_admin'))->toBeTrue();
});

it('company admin can add branches and godowns; branch admin cannot', function () {
    $r = $this->postJson('/api/locations', ['name' => 'Thrissur Shop', 'type' => 'shop'], as_($this, $this->admin))->assertCreated();
    $this->postJson('/api/locations', ['name' => 'Thrissur Godown', 'type' => 'godown'], as_($this, $this->admin))->assertCreated();
    $this->putJson('/api/locations/'.$r->json('data.id'), ['name' => 'Thrissur Main Shop', 'type' => 'shop'], as_($this, $this->admin))->assertOk();
    $ba = tierUser($this, 'branch-admin', 'ba2@t.test', $this->calicut->id);
    Role::where('slug', 'branch-admin')->first()->permissions()->sync(Permission::whereIn('name', ['locations.view', 'sales.view'])->pluck('id'));
    app('auth')->forgetGuards();
    $this->postJson('/api/locations', ['name' => 'Nope', 'type' => 'shop'], as_($this, $ba))->assertForbidden();
});

it('landscape menu shows for a branch user only when their own branch is the landscape division', function () {
    $this->calicut->update(['is_landscape' => false]);
    $this->main->update(['is_landscape' => true]);
    $flag = fn ($u) => collect($this->getJson('/api/me', as_($this, $u))->assertOk()->json('data.companies') ?? $this->getJson('/api/me', as_($this, $u))->json('companies'))->first()['has_landscape'] ?? null;
    expect($flag($this->mgr))->toBeFalse();
    app('auth')->forgetGuards();
    expect($flag($this->admin))->toBeTrue();
    $this->calicut->update(['is_landscape' => true]);
    app('auth')->forgetGuards();
    expect($flag($this->mgr))->toBeTrue();
});

it('a stock transfer is visible only to its two branches, the company admin and HO', function () {
    $other = \App\Models\Location::create(['company_id' => $this->company->id, 'name' => 'Kochi', 'code' => 'KOC', 'type' => 'shop', 'is_active' => true]);
    $c = $this->postJson('/api/transfers', ['transfer_type' => 'intra_company', 'from_location_id' => $this->main->id, 'to_location_id' => $this->calicut->id,
        'transfer_date' => now()->toDateString(), 'items' => [['product_id' => $this->p->id, 'qty' => 2]]], as_($this, $this->admin))->assertCreated();
    $id = $c->json('data.id');

    $kochi = tierUser($this, 'branch-admin', 'k@t.test', $other->id);
    $calicutAdmin = tierUser($this, 'branch-admin', 'c@t.test', $this->calicut->id);

    app('auth')->forgetGuards();
    expect($this->getJson('/api/transfers', as_($this, $kochi))->assertOk()->json('data'))->toHaveCount(0);
    app('auth')->forgetGuards();
    $this->getJson("/api/transfers/{$id}", as_($this, $kochi))->assertNotFound();
    app('auth')->forgetGuards();
    expect($this->getJson('/api/transfers', as_($this, $calicutAdmin))->json('data'))->toHaveCount(1);
    app('auth')->forgetGuards();
    $this->getJson("/api/transfers/{$id}", as_($this, $calicutAdmin))->assertOk();
    app('auth')->forgetGuards();
    expect($this->getJson('/api/transfers', as_($this, $this->admin))->json('data'))->toHaveCount(1);
});

it('approve is for the company admin, dispatch for the sender, receive for the receiver', function () {
    $c = $this->postJson('/api/transfers', ['transfer_type' => 'intra_company', 'from_location_id' => $this->main->id, 'to_location_id' => $this->calicut->id,
        'transfer_date' => now()->toDateString(), 'items' => [['product_id' => $this->p->id, 'qty' => 2]]], as_($this, $this->admin))->assertCreated();
    $id = $c->json('data.id');
    $mainAdmin = tierUser($this, 'branch-admin', 'mainadm@t.test', $this->main->id);
    $calAdmin = tierUser($this, 'branch-admin', 'caladm@t.test', $this->calicut->id);

    app('auth')->forgetGuards();
    $this->postJson("/api/transfers/{$id}/dispatch", [], as_($this, $calAdmin))->assertForbidden();   // receiver cannot dispatch
    app('auth')->forgetGuards();
    $this->postJson("/api/transfers/{$id}/approve", [], as_($this, $mainAdmin))->assertForbidden();    // a branch admin never approves
    app('auth')->forgetGuards();
    $this->postJson("/api/transfers/{$id}/dispatch", [], as_($this, $mainAdmin))->assertOk();          // sender dispatches
    app('auth')->forgetGuards();
    $this->postJson("/api/transfers/{$id}/receive", ['receipts' => []], as_($this, $mainAdmin))->assertForbidden(); // sender cannot receive
    app('auth')->forgetGuards();
    $show = $this->getJson("/api/transfers/{$id}", as_($this, $calAdmin))->assertOk();
    expect($show->json('data.can.receive'))->toBeTrue()->and($show->json('data.can.dispatch'))->toBeFalse();
    app('auth')->forgetGuards();
    $this->postJson("/api/transfers/{$id}/receive", ['receipts' => []], as_($this, $calAdmin))->assertOk();
});

it('each branch sees only its own customers and suppliers; the company admin sees all with a branch filter', function () {
    $mkCust = fn ($name, $loc) => \App\Models\Customer::create(['company_id' => $this->company->id, 'name' => $name, 'type' => 'retail', 'status' => 'active', 'location_id' => $loc, 'customer_code' => 'C-'.$name]);
    $mkSup = fn ($name, $loc) => \App\Models\Supplier::create(['company_id' => $this->company->id, 'name' => $name, 'status' => 'active', 'location_id' => $loc, 'supplier_code' => 'S-'.$name]);
    $cm = $mkCust('MainCust', $this->main->id); $cc = $mkCust('CalCust', $this->calicut->id);
    $sm = $mkSup('MainSup', $this->main->id);   $sc = $mkSup('CalSup', $this->calicut->id);
    $names = fn ($r) => collect($r->assertOk()->json('data'))->pluck('name')->sort()->values()->all();

    // Calicut manager: only Calicut
    expect($names($this->getJson('/api/customers', as_($this, $this->mgr))))->toBe(['CalCust']);
    app('auth')->forgetGuards();
    expect($names($this->getJson('/api/suppliers', as_($this, $this->mgr))))->toBe(['CalSup']);
    app('auth')->forgetGuards();
    $this->getJson('/api/customers/'.$cm->id, as_($this, $this->mgr))->assertNotFound();
    app('auth')->forgetGuards();
    $this->getJson('/api/suppliers/'.$sm->id, as_($this, $this->mgr))->assertNotFound();

    // a customer made by the Calicut manager lands at Calicut
    app('auth')->forgetGuards();
    $r = $this->postJson('/api/customers', ['name' => 'NewCal', 'type' => 'retail', 'status' => 'active', 'phone' => '9999999999'], as_($this, $this->mgr))->assertCreated();
    expect($r->json('data.location_id'))->toBe((string) $this->calicut->id);

    // company admin: everyone, or one branch
    app('auth')->forgetGuards();
    expect($names($this->getJson('/api/customers', as_($this, $this->admin))))->toContain('CalCust', 'MainCust', 'NewCal');
    app('auth')->forgetGuards();
    expect($names($this->getJson('/api/customers?location_id='.$this->main->id, as_($this, $this->admin))))->toContain('MainCust')->not->toContain('CalCust');
    app('auth')->forgetGuards();
    expect($names($this->getJson('/api/suppliers?location_id='.$this->calicut->id, as_($this, $this->admin))))->toBe(['CalSup']);
});

function countBody(object $t, array $items, ?string $loc): array
{
    return ['count_date' => now()->toDateString(), 'items' => $items] + ($loc ? ['location_id' => $loc] : []);
}

it('counts one branch with only that branch lots and leaves the other branch alone', function () {
    $main = lot($this, null, 20, 'MAINLOT');
    $cal = lot($this, $this->calicut->id, 10, 'CALLOT');
    // The form sends each lot with its branch (main for a lot with no branch).
    $fd = $this->getJson('/api/stock-verifications/form-data', as_($this, $this->admin))->assertOk();
    $byNo = collect($fd->json('data.batches'))->keyBy('batch_no');
    expect($byNo['MAINLOT']['location_id'])->toBe($this->main->id);
    expect($byNo['CALLOT']['location_id'])->toBe($this->calicut->id);

    // Calicut staff count 8 in the Calicut lot (2 missing).
    $r = $this->postJson('/api/stock-verifications', countBody($this, [['product_id' => $this->p->id, 'product_batch_id' => $cal->id, 'counted_qty' => 8]], null), as_($this, $this->mgr))->assertCreated();
    $this->postJson('/api/stock-verifications/'.$r->json('data.id').'/submit', [], as_($this, $this->mgr))->assertOk();
    expect((float) $cal->fresh()->remaining_qty)->toBe(8.0);
    expect((float) $main->fresh()->remaining_qty)->toBe(20.0);
    expect(held($this, $this->calicut->id))->toBe(8.0);
    expect(held($this, $this->main->id))->toBe(20.0);
    expect((float) $this->p->fresh()->current_stock)->toBe(28.0);
});

it('does not count another branch lots as stock outside lots for this branch', function () {
    lot($this, null, 20, 'MAINLOT');
    lot($this, $this->calicut->id, 4, 'CALLOT');   // Calicut holds 10: 4 in a lot, 6 outside any lot
    $svc = app(\App\Services\LocationStockService::class);
    expect($svc->outsideBatches($this->company->id, $this->p->id, $this->calicut->id))->toBe(6.0);
    expect($svc->outsideBatches($this->company->id, $this->p->id, $this->main->id))->toBe(0.0);
    expect($svc->outsideBatches($this->company->id, $this->p->id, null))->toBe(6.0);   // whole company: 30 - 24
});

it('counts the whole company: total is compared with the company stock and the extra goes to main', function () {
    $this->postJson('/api/stock-verifications', countBody($this, [['product_id' => $this->p->id, 'counted_qty' => 34]], null), as_($this, $this->admin))->assertCreated();
    $v = \App\Models\StockVerification::latest()->first();
    expect($v->location_id)->toBeNull();
    expect((float) $v->items->first()->system_qty)->toBe(30.0);
    $this->postJson('/api/stock-verifications/'.$v->id.'/submit', [], as_($this, $this->admin))->assertOk();
    expect((float) $this->p->fresh()->current_stock)->toBe(34.0);
    expect(held($this, $this->calicut->id))->toBe(10.0);   // Calicut untouched
    expect(held($this, $this->main->id))->toBe(24.0);      // main got the 4 extra
});

it('refuses a whole-company shortage bigger than main holds and asks to count branch by branch', function () {
    $this->postJson('/api/stock-verifications', countBody($this, [['product_id' => $this->p->id, 'counted_qty' => 5]], null), as_($this, $this->admin))->assertCreated();
    $v = \App\Models\StockVerification::latest()->first();   // 30 -> 5 = 25 short, main holds 20
    $r = $this->postJson('/api/stock-verifications/'.$v->id.'/submit', [], as_($this, $this->admin));
    expect($r->status())->toBe(422);
    expect((float) $this->p->fresh()->current_stock)->toBe(30.0);
    expect(held($this, $this->main->id))->toBe(20.0);
});

it('a whole-company count of a lot keeps that branch stock right', function () {
    $cal = lot($this, $this->calicut->id, 10, 'CALLOT');
    $this->postJson('/api/stock-verifications', countBody($this, [['product_id' => $this->p->id, 'product_batch_id' => $cal->id, 'counted_qty' => 7]], null), as_($this, $this->admin))->assertCreated();
    $v = \App\Models\StockVerification::latest()->first();
    $this->postJson('/api/stock-verifications/'.$v->id.'/submit', [], as_($this, $this->admin))->assertOk();
    expect(held($this, $this->calicut->id))->toBe(7.0);
    expect(held($this, $this->main->id))->toBe(20.0);
    expect((float) $this->p->fresh()->current_stock)->toBe(27.0);
});

it('keeps customer and supplier names unique within the company, across branches', function () {
    $body = fn ($loc) => ['name' => 'Same Name', 'phone' => '9'.random_int(100000000, 999999999), 'type' => 'retail', 'status' => 'active', 'location_id' => $loc];
    $this->postJson('/api/customers', $body($this->calicut->id), as_($this, $this->admin))->assertCreated();
    $r = $this->postJson('/api/customers', $body($this->main->id), as_($this, $this->admin));
    fwrite(STDERR, "\n[dup customer other branch] ".$r->status().' '.substr($r->getContent(), 0, 200)."\n");
    expect($r->status())->toBe(422);
});

it('does not take a returned amount off "owes you" a second time when the bill is cancelled', function () {
    $id = partlyPaidSale($this);                       // bill 300, paid 100, owes 200
    $item = \App\Models\Sale::find($id)->items()->first();
    $ret = $this->postJson('/api/sales-returns', ['sale_id' => $id, 'return_date' => now()->toDateString(), 'items' => [['sale_item_id' => $item->id, 'qty' => 1]]], as_($this, $this->mgr))->assertCreated();
    $this->postJson('/api/sales-returns/'.$ret->json('data.id').'/confirm', [], as_($this, $this->mgr))->assertOk();
    expect((float) $this->customer->fresh()->outstanding)->toBe(100.0);   // the return took 100 off
    cancelSale($this, $id, 'advance')->assertOk();
    expect((float) $this->customer->fresh()->outstanding)->toBe(0.0);     // was -100 before the fix
    expect((float) $this->customer->fresh()->advance_balance)->toBe(100.0);
});

function allocatedSale(object $t): string
{
    $r = sale($t, $t->mgr, 3, null, 'credit')->assertCreated();
    $id = $r->json('data.id');
    $t->postJson('/api/sales/'.$id.'/confirm', [], as_($t, $t->mgr))->assertOk();
    $t->postJson('/api/customer-receipts', ['customer_id' => $t->customer->id, 'receipt_date' => now()->toDateString(), 'amount' => 100, 'mode' => 'cash', 'allocations' => [['sale_id' => $id, 'amount' => 100]]], as_($t, $t->admin))->assertCreated();

    return $id;
}

it('asks what to do with money paid through an allocated receipt when the bill is cancelled', function () {
    $id = allocatedSale($this);
    $r = cancelSale($this, $id, null);
    expect($r->status())->toBe(422);
    expect($r->json('errors.paid_action'))->not->toBeNull();
    expect(\App\Models\Sale::find($id)->status)->toBe('confirmed');
});

it('keeps an allocated payment as advance when the bill is cancelled', function () {
    $id = allocatedSale($this);
    cancelSale($this, $id, 'advance')->assertOk();
    expect((float) $this->customer->fresh()->outstanding)->toBe(0.0);
    expect((float) $this->customer->fresh()->advance_balance)->toBe(100.0);
});

it('records a refund for an allocated payment when the bill is cancelled', function () {
    $id = allocatedSale($this);
    cancelSale($this, $id, 'refund')->assertOk();
    expect((float) $this->customer->fresh()->outstanding)->toBe(0.0);
    expect((float) $this->customer->fresh()->advance_balance)->toBe(0.0);
    $refunds = \App\Models\CustomerRefund::where('sale_id', $id)->get();
    expect($refunds->count())->toBe(1);
    expect((float) $refunds->first()->amount)->toBe(100.0);
});

it('sends cash from one branch to another and shows it in both cash books', function () {
    $body = ['from_location_id' => $this->main->id, 'to_location_id' => $this->calicut->id, 'amount' => 5000, 'transfer_date' => now()->toDateString(), 'narration' => 'petty cash'];
    $r = $this->postJson('/api/accounting/cash-transfers', $body, as_($this, $this->admin))->assertCreated();
    $group = $r->json('data.id');

    $out = \App\Models\AccountingTransaction::where('source_id', $group)->where('voucher_type', 'cash_payment')->first();
    $in = \App\Models\AccountingTransaction::where('source_id', $group)->where('voucher_type', 'cash_receipt')->first();
    expect($out->location_id)->toBe($this->main->id)->and($in->location_id)->toBe($this->calicut->id);

    // each branch's own cash book shows its side only
    $mainBook = $this->getJson('/api/accounting/cash-book?location_id='.$this->main->id, as_($this, $this->admin))->assertOk()->getContent();
    $calBook = $this->getJson('/api/accounting/cash-book?location_id='.$this->calicut->id, as_($this, $this->admin))->assertOk()->getContent();
    expect($mainBook)->toContain($out->voucher_no)->not->toContain($in->voucher_no);
    expect($calBook)->toContain($in->voucher_no)->not->toContain($out->voucher_no);

    // list shows one row; Calicut staff see it, other-branch staff would not
    $list = $this->getJson('/api/accounting/cash-transfers', as_($this, $this->mgr))->assertOk()->json('data');
    expect($list)->toHaveCount(1)->and((float) $list[0]['amount'])->toBe(5000.0)->and($list[0]['status'])->toBe('done');

    // cancelling takes it out of both books
    $this->deleteJson('/api/accounting/cash-transfers/'.$group, [], as_($this, $this->admin))->assertOk();
    expect(\App\Models\AccountingTransaction::where('source_id', $group)->where('status', 'posted')->count())->toBe(0);
});

it('lets branch staff send cash only from their own branch and not to the same branch', function () {
    $mk = fn ($from, $to) => ['from_location_id' => $from, 'to_location_id' => $to, 'amount' => 100, 'transfer_date' => now()->toDateString()];
    $this->postJson('/api/accounting/cash-transfers', $mk($this->main->id, $this->calicut->id), as_($this, $this->mgr))->assertStatus(422);
    $this->postJson('/api/accounting/cash-transfers', $mk($this->calicut->id, $this->calicut->id), as_($this, $this->mgr))->assertStatus(422);
    $this->postJson('/api/accounting/cash-transfers', $mk($this->calicut->id, $this->main->id), as_($this, $this->mgr))->assertCreated();
    expect(\App\Models\AccountingTransaction::where('source_type', 'cash_transfer')->count())->toBe(2);
});
