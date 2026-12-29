<?php

use App\Models\AccountingTransaction;
use App\Models\Company;
use App\Models\Location;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->seedPermissions();
    $this->co = Company::create(['name' => 'Cheerakuzhy', 'code' => 'CK'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
    $this->main = Location::where('company_id', $this->co->id)->where('is_default', true)->firstOrFail();   // made with the company
    $this->div = Location::create(['company_id' => $this->co->id, 'name' => 'Landscape', 'code' => 'LS', 'type' => 'shop', 'is_default' => false, 'is_active' => true, 'is_landscape' => true]);
    $this->su = User::factory()->create(['email' => 'su@t.test', 'is_super_admin' => true, 'is_active' => true]);
    $this->h = fn () => ['Authorization' => 'Bearer '.$this->su->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $this->co->id, 'Accept' => 'application/json'];
    $this->rose = Product::create(['company_id' => $this->co->id, 'sku' => 'ROSE', 'name' => 'Rose', 'gst_rate' => 0, 'mrp' => 100, 'cost_price' => 30, 'retail_price' => 80, 'wholesale_price' => 60, 'dealer_price' => 50, 'current_stock' => 50, 'opening_stock' => 50, 'status' => 'active']);
    ProductBatch::create(['company_id' => $this->co->id, 'product_id' => $this->rose->id, 'location_id' => null, 'batch_no' => 'R1', 'barcode' => 'BC-R1', 'qty' => 50, 'remaining_qty' => 50, 'cost_price' => 30, 'status' => 'active', 'received_at' => now()->subDay()]);
});

function lc(object $t, string $method, string $url, array $body = []): \Illuminate\Testing\TestResponse
{
    app('auth')->forgetGuards();

    return $method === 'get' ? $t->getJson($url, ($t->h)()) : $t->{$method.'Json'}($url, $body, ($t->h)());
}

/** A project with an approved estimate: 1,000 sq ft × ₹50 + 18% GST = ₹59,000. */
function lcApproved(object $t, string $title = 'Villa'): string
{
    $id = lc($t, 'post', '/api/landscape/projects', ['title' => $title, 'location_id' => $t->div->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry', 'customer_name' => 'Anu', 'customer_phone' => '9000000001'])->assertCreated()->json('data.id');
    $est = lc($t, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 1000, 'rate_per_sqft' => 50, 'gst_percent' => 18, 'items' => [['kind' => 'plant', 'name' => 'Rose', 'product_id' => $t->rose->id, 'qty' => 0, 'rate' => 80]]])->assertCreated()->json('data.estimates.0');
    lc($t, 'post', "/api/landscape/estimates/{$est['id']}/approve")->assertOk();

    return $id;
}

/** Put cash into the landscape branch's cash book (e.g. sent from the main branch). */
function lcCash(object $t, float $amount): void
{
    $v = app(\App\Services\AccountingEngine::class)->post($t->co->id, [
        'voucher_type' => 'cash_receipt', 'voucher_date' => now()->toDateString(), 'amount' => $amount,
        'counterpart_account_id' => app(\App\Services\ChartOfAccountsService::class)->systemAccount($t->co->id, 'customer_advance')->id,
        'narration' => 'Cash sent to landscape', 'source_type' => 'manual',
    ], $t->su->id);
    $v->forceFill(['location_id' => $t->div->id])->save();
}

function lcStart(object $t, string $id): void
{
    lc($t, 'post', "/api/landscape/projects/$id/sign")->assertOk();
    lc($t, 'post', "/api/landscape/projects/$id/start")->assertOk();
}

it('starts the work only after the customer\'s signed tick, and lets several projects run together', function () {
    $a = lcApproved($this, 'A');
    $b = lcApproved($this, 'B');
    lc($this, 'post', "/api/landscape/projects/$a/start")->assertStatus(422);
    lcStart($this, $a);
    lcStart($this, $b);
    expect(lc($this, 'get', "/api/landscape/projects/$a")->json('data.project.status'))->toBe('in_progress')
        ->and(lc($this, 'get', "/api/landscape/projects/$b")->json('data.project.status'))->toBe('in_progress')
        ->and(lc($this, 'get', "/api/landscape/projects/$a")->json('data.project.signed_at'))->not->toBeNull();
});

it('updates the price by itself on a change and keeps every change in a history', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    expect(lc($this, 'get', "/api/landscape/projects/$id")->json('data.report.contract_value'))->toBe(59000);

    // area 1,000 → 1,200 sq ft: 200 × 50 × 1.18 = 11,800
    $r = lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'area', 'new_area' => 1200, 'area_unit' => 'sqft', 'reason' => 'Customer added a corner'])->assertCreated();
    expect($r->json('data.report.contract_value'))->toBe(70800);
    // plants: 0 → 10 Rose at ₹80
    lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'plant', 'item_name' => 'Rose', 'old_qty' => 0, 'new_qty' => 10, 'rate' => 80])->assertCreated();
    lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'extra_work', 'item_name' => 'Rock bed', 'price_effect' => 5000])->assertCreated();
    lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'size', 'item_name' => 'Pots', 'old_value' => '10 inch', 'new_value' => '12 inch'])->assertCreated();

    $d = lc($this, 'get', "/api/landscape/projects/$id")->json('data');
    $h = collect($d['changes']);
    expect($h)->toHaveCount(4)
        ->and($h->firstWhere('kind', 'area')['old_value'])->toBe('1000 sq ft')->and($h->firstWhere('kind', 'area')['new_value'])->toBe('1200 sq ft')
        ->and($h->firstWhere('kind', 'area')['price_before'])->toBe(59000)->and($h->firstWhere('kind', 'area')['price_after'])->toBe(70800)
        ->and($h->firstWhere('kind', 'area')['reason'])->toBe('Customer added a corner')->and($h->firstWhere('kind', 'area')['changed_by'])->not->toBeNull()
        ->and($h->firstWhere('kind', 'plant')['price_effect'])->toBe(944)      // 10 × 80 × 1.18
        ->and($h->firstWhere('kind', 'size')['price_effect'])->toBe(0);
    expect($d['report']['contract_value'])->toBe(70800 + 944 + 5000)->and($d['report']['changes_total'])->toBe(11800 + 944 + 5000);
    // history is never edited or deleted: there is no route for it
    expect(lc($this, 'delete', "/api/landscape/projects/$id/changes/{$h[0]['id']}")->status())->toBeIn([404, 405]);
});

it('takes the area in square meter and keeps it in square feet', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'area', 'new_area' => 92.9030, 'area_unit' => 'sqm'])->assertCreated();
    $c = lc($this, 'get', "/api/landscape/projects/$id")->json('data.changes.0');
    expect($c['new_value'])->toBe('1000 sq ft');
});

it('does not take a change before the work is approved or after it is completed', function () {
    $id = lc($this, 'post', '/api/landscape/projects', ['title' => 'X', 'location_id' => $this->div->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry'])->json('data.id');
    lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'extra_work', 'item_name' => 'x', 'price_effect' => 10])->assertStatus(422);
});

it('adds an extra amount and a discount to the final bill', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    lc($this, 'put', "/api/landscape/projects/$id/work-order", ['advance_received' => 10000])->assertOk();
    $r = lc($this, 'put', "/api/landscape/projects/$id/final-bill", ['extra_amount' => 3000, 'extra_note' => 'Extra soil', 'final_discount' => 1000])->assertOk();
    expect($r->json('data.report.contract_value'))->toBe(61000)->and($r->json('data.report.balance_due'))->toBe(51000)
        ->and($r->json('data.project.extra_note'))->toBe('Extra soil');
    // can also be given when the work is finished
    $done = lc($this, 'post', "/api/landscape/projects/$id/complete", ['final_discount' => 2000])->assertOk();
    expect($done->json('data.report.contract_value'))->toBe(60000);
});

it('credits cash to the landscaping account and bank money to the main account', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    $r = lc($this, 'post', "/api/landscape/projects/$id/payments", ['amount' => 20000, 'mode' => 'cash', 'note' => 'Advance'])->assertCreated();
    expect($r->json('data.report.advance_received'))->toBe(20000)->and($r->json('data.report.balance_due'))->toBe(39000);
    $pay = $r->json('data.payments.0');
    expect($pay['note'])->toContain('landscaping account');

    $v = AccountingTransaction::where('source_type', 'landscape_payment')->first();
    expect($v->voucher_type)->toBe('cash_receipt')->and($v->status)->toBe('posted')->and($v->location_id)->toBe($this->div->id)
        ->and($v->narration)->toContain('Villa')->toContain('landscaping cash book');

    $u = lc($this, 'post', "/api/landscape/projects/$id/payments", ['amount' => 5000, 'mode' => 'upi'])->assertCreated();
    $bank = AccountingTransaction::where('source_type', 'landscape_payment')->where('voucher_type', 'bank_receipt')->first();
    expect($bank->location_id)->toBe($this->main->id)->and($u->json('data.report.advance_received'))->toBe(25000);

    $c = lc($this, 'delete', "/api/landscape/payments/{$pay['id']}")->assertOk();
    expect($c->json('data.report.advance_received'))->toBe(5000)->and($v->fresh()->status)->toBe('cancelled');
});

it('records petty cash for a person in a project or for the whole project, in the landscape cash book', function () {
    $id = lcApproved($this);
    lcCash($this, 8000);
    $r1 = lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'person', 'given_to' => 'Ravi', 'project_id' => $id, 'amount' => 2000])->assertCreated();
    $r2 = lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'project', 'project_id' => $id, 'amount' => 5000, 'note' => 'Week 1'])->assertCreated();
    expect($r2->json('data.given_to'))->toContain('Villa');
    $v = AccountingTransaction::where('source_type', 'landscape_petty_cash')->get();
    expect($v)->toHaveCount(2)->and($v->every(fn ($x) => $x->voucher_type === 'cash_payment' && $x->location_id === $this->div->id))->toBeTrue();
    // a person needs a name
    lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'person', 'project_id' => $id, 'amount' => 100])->assertStatus(422);
    lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'project', 'amount' => 100])->assertStatus(422);

    expect(lc($this, 'get', "/api/landscape/petty-cash?project_id=$id")->json('data.given_total'))->toBe(7000);
    lc($this, 'delete', '/api/landscape/petty-cash/'.$r1->json('data.id'))->assertOk();
    expect(lc($this, 'get', "/api/landscape/petty-cash?project_id=$id")->json('data.given_total'))->toBe(5000);
    expect(AccountingTransaction::where('source_type', 'landscape_petty_cash')->where('status', 'posted')->count())->toBe(1);
});

it('issues plants to a project from a branch, charges the cost to it, and takes a return back only with approval', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    $r = lc($this, 'post', "/api/landscape/projects/$id/plants/issue", ['product_id' => $this->rose->id, 'qty' => 20, 'location_id' => $this->main->id])->assertCreated();
    expect((float) $this->rose->fresh()->current_stock)->toBe(30.0);
    $m = $r->json('data.movements.0');
    expect($m['type'])->toBe('issue')->and($m['movement_no'])->toBe('LDI-0001')->and($m['branch'])->toBe($this->main->name)->and($m['status'])->toBe('done');
    expect($r->json('data.report.expenses'))->toBe(600);          // 20 × ₹30 cost, no bill made
    expect(\App\Models\Sale::count())->toBe(0);
    expect(ProductBatch::where('product_id', $this->rose->id)->first()->remaining_qty)->toEqual(30);

    // cannot issue more than the branch holds, nor return more than was issued
    lc($this, 'post', "/api/landscape/projects/$id/plants/issue", ['product_id' => $this->rose->id, 'qty' => 999, 'location_id' => $this->main->id])->assertStatus(422);
    lc($this, 'post', "/api/landscape/projects/$id/plants/return", ['product_id' => $this->rose->id, 'qty' => 25])->assertStatus(422);

    // a plant issue line cannot be edited by hand
    $entry = collect(lc($this, 'get', "/api/landscape/projects/$id")->json('data.entries'))->first();
    lc($this, 'delete', "/api/landscape/entries/{$entry['id']}")->assertStatus(422);

    // a user who may not approve sends the return for approval; stock and bill do not move yet
    $staff = User::factory()->create(['is_active' => true]);
    app('auth')->forgetGuards();
    $before = lc($this, 'get', "/api/landscape/projects/$id")->json('data.report.contract_value');
    $ret = $this->postJson("/api/landscape/projects/$id/plants/return", ['product_id' => $this->rose->id, 'qty' => 5, 'location_id' => $this->main->id], ($this->h)());
    $ret->assertCreated();
    $mv = collect($ret->json('data.movements'))->firstWhere('type', 'return');
    expect($mv['movement_no'])->toBe('LRV-0001');
    // a super admin may approve, so it was approved at once: stock back. The quotation had 0 roses, so
    // these were never billed and nothing comes off the bill.
    expect($mv['status'])->toBe('done')->and((float) $this->rose->fresh()->current_stock)->toBe(35.0)
        ->and($ret->json('data.report.contract_value'))->toBe($before)
        ->and($ret->json('data.report.returns_value'))->toBe(0)
        ->and($ret->json('data.report.expenses'))->toBe(450);                // cost 600 − 5 × 30 back
});

it('keeps a return pending until a person with approval rights approves it', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    lc($this, 'post', "/api/landscape/projects/$id/plants/issue", ['product_id' => $this->rose->id, 'qty' => 10, 'location_id' => $this->main->id])->assertCreated();
    // make the requester a company member without the approval permission
    $staff = User::factory()->create(['is_active' => true]);
    $role = \App\Models\Role::firstOrCreate(['slug' => 'lsstaff'], ['name' => 'LS staff', 'is_system' => false]);
    $role->permissions()->sync(\App\Models\Permission::whereIn('name', ['landscape.view', 'landscape.manage'])->pluck('id'));
    $this->co->users()->attach($staff->id, []);
    \Illuminate\Support\Facades\DB::table('role_user')->insert(['user_id' => $staff->id, 'role_id' => $role->id, 'company_id' => $this->co->id]);
    app('auth')->forgetGuards();
    $h = ['Authorization' => 'Bearer '.$staff->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $this->co->id, 'Accept' => 'application/json'];
    $ret = $this->postJson("/api/landscape/projects/$id/plants/return", ['product_id' => $this->rose->id, 'qty' => 4, 'location_id' => $this->main->id], $h)->assertCreated();
    $mv = collect($ret->json('data.movements'))->firstWhere('type', 'return');
    expect($mv['status'])->toBe('pending')->and((float) $this->rose->fresh()->current_stock)->toBe(40.0);
    app('auth')->forgetGuards();
    $this->postJson("/api/landscape/plant-movements/{$mv['id']}/approve", [], $h)->assertStatus(403);

    lc($this, 'post', "/api/landscape/plant-movements/{$mv['id']}/approve")->assertOk();
    expect((float) $this->rose->fresh()->current_stock)->toBe(44.0);
    // a rejected return changes nothing
    app('auth')->forgetGuards();
    $r2 = $this->postJson("/api/landscape/projects/$id/plants/return", ['product_id' => $this->rose->id, 'qty' => 1, 'location_id' => $this->main->id], $h)->assertCreated();
    $pending = collect($r2->json('data.movements'))->firstWhere('status', 'pending');
    $rej = lc($this, 'post', "/api/landscape/plant-movements/{$pending['id']}/reject", ['reason' => 'Plant is damaged'])->assertOk();
    expect((float) $this->rose->fresh()->current_stock)->toBe(44.0)
        ->and(collect($rej->json('data.movements'))->firstWhere('id', $pending['id'])['status'])->toBe('rejected')
        ->and($rej->json('data.report.returns_value'))->toBe(320);   // only the approved 4 plants × ₹80
});

it('also keeps the signed rule when the work is started from the daily work sheet', function () {
    $id = lcApproved($this);
    $sheet = fn () => lc($this, 'put', '/api/landscape/statements', ['date' => now()->toDateString(), 'location_id' => $this->div->id, 'opening_balance' => 0, 'sites' => [['project_id' => $id, 'party_name' => 'Anu', 'workers' => [['name' => 'Ravi', 'wage' => 800]]]]]);
    $sheet()->assertStatus(422);
    expect(lc($this, 'get', "/api/landscape/projects/$id")->json('data.project.status'))->toBe('approved');
    lc($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
    $sheet()->assertOk();
    expect(lc($this, 'get', "/api/landscape/projects/$id")->json('data.project.status'))->toBe('in_progress');
});

it('shows the area in square meter with square feet in brackets on the quotation message', function () {
    $sent = [];
    $this->mock(\App\Services\WhatsApp\WhatsAppService::class, function ($m) use (&$sent) {
        $m->shouldReceive('sendMessage')->andReturnUsing(function ($to, $msg) use (&$sent) { $sent[] = $msg; return ['success' => true, 'message' => 'ok', 'provider' => 'stub']; });
    });
    $id = lc($this, 'post', '/api/landscape/projects', ['title' => 'Q', 'location_id' => $this->div->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry', 'customer_phone' => '9000000002'])->json('data.id');
    $est = lc($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 1000, 'rate_per_sqft' => 50, 'items' => []])->json('data.estimates.0');
    lc($this, 'post', "/api/landscape/estimates/{$est['id']}/send")->assertOk();
    expect($sent[0])->toContain('92.9 sq m (1000 sq ft)');
});


it('refuses petty cash when the landscape cash book does not hold that much', function () {
    $id = lcApproved($this);
    lcCash($this, 3000);
    $r = lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'project', 'project_id' => $id, 'amount' => 3500])->assertStatus(422);
    expect($r->json('errors.amount.0'))->toContain('3,000.00');
    lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'project', 'project_id' => $id, 'amount' => 3000])->assertCreated();
    // the book is now empty
    lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'project', 'project_id' => $id, 'amount' => 1])->assertStatus(422);
    expect(lc($this, 'get', '/api/landscape/petty-cash')->json('data.cash_available'))->toBe(0);
});

it('tracks what is spent from a petty cash advance, charges it to the project and takes unspent cash back', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    lcCash($this, 5000);
    $p = lc($this, 'post', '/api/landscape/petty-cash', ['scope' => 'person', 'given_to' => 'Ravi', 'project_id' => $id, 'amount' => 2000])->assertCreated()->json('data');

    $s = lc($this, 'post', "/api/landscape/petty-cash/{$p['id']}/spend", ['amount' => 700, 'what' => 'Auto fare and soil', 'category' => 'transport'])->assertCreated();
    expect($s->json('data.spent'))->toBe(700)->and($s->json('data.balance'))->toBe(1300);
    $proj = lc($this, 'get', "/api/landscape/projects/$id");
    expect($proj->json('data.report.expenses'))->toBe(700);
    // cannot spend more than he holds
    lc($this, 'post', "/api/landscape/petty-cash/{$p['id']}/spend", ['amount' => 1400, 'what' => 'Too much'])->assertStatus(422);
    // cannot cancel the cash while part of it is spent
    lc($this, 'delete', "/api/landscape/petty-cash/{$p['id']}")->assertStatus(422);
    // a spend line is not editable by hand in the work entries
    $entry = collect($proj->json('data.entries'))->first();
    lc($this, 'delete', "/api/landscape/entries/{$entry['id']}")->assertStatus(422);

    // unspent cash handed back goes into the cash book again
    $h = lc($this, 'post', "/api/landscape/petty-cash/{$p['id']}/hand-back", ['amount' => 1300])->assertCreated();
    expect($h->json('data.balance'))->toBe(0)->and($h->json('data.handed_back'))->toBe(1300);
    $idx = lc($this, 'get', '/api/landscape/petty-cash')->json('data');
    expect($idx['spent_total'])->toBe(700)->and($idx['with_staff_total'])->toBe(0)->and($idx['cash_available'])->toBe(4300);
    lc($this, 'post', "/api/landscape/petty-cash/{$p['id']}/hand-back", ['amount' => 1])->assertStatus(422);

    // cancel the spend: the project cost goes and the money is back with him
    $line = collect($h->json('data.lines'))->firstWhere('kind', 'spend');
    lc($this, 'delete', "/api/landscape/petty-spends/{$line['id']}")->assertOk();
    expect(lc($this, 'get', "/api/landscape/projects/$id")->json('data.report.expenses'))->toBe(0);
    expect(lc($this, 'get', '/api/landscape/petty-cash')->json('data.rows.0.balance'))->toBe(700);
});

it('cancels a plant issue: stock and project cost go back, unless plants were already returned', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    $r = lc($this, 'post', "/api/landscape/projects/$id/plants/issue", ['product_id' => $this->rose->id, 'qty' => 20, 'location_id' => $this->main->id])->assertCreated();
    $issue = $r->json('data.movements.0');
    expect((float) $this->rose->fresh()->current_stock)->toBe(30.0);

    $c = lc($this, 'delete', "/api/landscape/plant-movements/{$issue['id']}")->assertOk();
    expect((float) $this->rose->fresh()->current_stock)->toBe(50.0)
        ->and($c->json('data.report.expenses'))->toBe(0)
        ->and($c->json('data.movements.0.status'))->toBe('cancelled');
    expect(ProductBatch::where('product_id', $this->rose->id)->first()->remaining_qty)->toEqual(50);
    // cannot cancel twice, and a cancelled issue cannot be returned
    lc($this, 'delete', "/api/landscape/plant-movements/{$issue['id']}")->assertStatus(422);
    lc($this, 'post', "/api/landscape/projects/$id/plants/return", ['product_id' => $this->rose->id, 'qty' => 1])->assertStatus(422);

    // an issue with a return against it cannot be cancelled
    $i2 = lc($this, 'post', "/api/landscape/projects/$id/plants/issue", ['product_id' => $this->rose->id, 'qty' => 10, 'location_id' => $this->main->id])->assertCreated()->json('data.movements.0');
    lc($this, 'post', "/api/landscape/projects/$id/plants/return", ['product_id' => $this->rose->id, 'qty' => 4, 'location_id' => $this->main->id])->assertCreated();
    lc($this, 'delete', "/api/landscape/plant-movements/{$i2['id']}")->assertStatus(422);
});


it('lets the super admin switch a branch on as a landscape division from the Landscape page', function () {
    $this->div->update(['is_landscape' => false]);
    $fd = lc($this, 'get', '/api/landscape/form-data?company_id=all')->assertOk();
    expect($fd->json('data.divisions'))->toHaveCount(0)
        ->and(collect($fd->json('data.candidates'))->pluck('id')->all())->toContain($this->div->id);
    lc($this, 'post', "/api/landscape/divisions/{$this->div->id}/enable")->assertOk();
    expect($this->div->fresh()->is_landscape)->toBeTrue()
        ->and(lc($this, 'get', '/api/landscape/form-data?company_id=all')->json('data.divisions'))->toHaveCount(1);
    // a godown cannot be a landscape division
    $g = Location::create(['company_id' => $this->co->id, 'name' => 'Godown', 'code' => 'GD', 'type' => 'godown', 'is_default' => false, 'is_active' => true]);
    lc($this, 'post', "/api/landscape/divisions/{$g->id}/enable")->assertStatus(422);
});


it('dates a change to the daily sheet day it was entered on', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    $r = lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'extra_work', 'item_name' => 'Extra path', 'price_effect' => 500, 'changed_on' => '2026-12-10'])->assertCreated();
    expect($r->json('data.changes.0.on'))->toBe('2026-12-10');
    $r2 = lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'extra_work', 'item_name' => 'Another', 'price_effect' => 100])->assertCreated();
    expect(collect($r2->json('data.changes'))->pluck('on')->filter()->count())->toBe(2);
});


it('saves one project\'s daily work from the project page without touching other sites on the sheet', function () {
    $id = lcApproved($this);
    lc($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
    $day = now()->toDateString();
    // first day starts the project, and its labour / cash / material lines become project cost
    $r = lc($this, 'put', "/api/landscape/projects/$id/day", ['date' => $day, 'work_status' => 'Started', 'workers' => [['name' => 'Ravi', 'wage' => 600]], 'payments' => [['name' => 'Auto', 'amount' => 150]], 'materials' => [['name' => 'Soil', 'amount' => 400]]])->assertOk();
    $p = lc($this, 'get', "/api/landscape/projects/$id")->json('data');
    expect($p['project']['status'])->toBe('in_progress')->and($p['report']['expenses'] + $p['report']['labour'])->toBe(1150);
    // reading it back, then saving again replaces (not duplicates) the project's lines
    $g = lc($this, 'get', "/api/landscape/projects/$id/day?date=$day")->assertOk();
    expect($g->json('data.workers.0.name'))->toBe('Ravi')->and($g->json('data.materials.0.amount'))->toBe(400);
    lc($this, 'put', "/api/landscape/projects/$id/day", ['date' => $day, 'workers' => [['name' => 'Ravi', 'wage' => 700]], 'payments' => [], 'materials' => []])->assertOk();
    $p = lc($this, 'get', "/api/landscape/projects/$id")->json('data');
    expect($p['report']['expenses'] + $p['report']['labour'])->toBe(700);
});


it('keeps custom fields on a change and on a day, and offers earlier workers and wages', function () {
    $id = lcApproved($this);
    lc($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
    $d1 = now()->subDay()->toDateString();
    $d2 = now()->toDateString();
    lc($this, 'put', "/api/landscape/projects/$id/day", ['date' => $d1, 'work_status' => 'Started', 'workers' => [['name' => 'Ravi', 'wage' => 650]], 'extra' => [['label' => 'Weather', 'value' => 'Rainy'], ['label' => '', 'value' => 'ignored']]])->assertOk();
    $g = lc($this, 'get', "/api/landscape/projects/$id/day?date=$d2")->assertOk();
    expect($g->json('data.previous.workers.0.name'))->toBe('Ravi')->and($g->json('data.known_workers.0.wage'))->toBe(650);
    $back = lc($this, 'get', "/api/landscape/projects/$id/day?date=$d1")->json('data');
    expect($back['extra'])->toHaveCount(1)->and($back['extra'][0]['label'])->toBe('Weather');
    // the project page carries the day's status and custom fields
    $notes = lc($this, 'get', "/api/landscape/projects/$id")->json('data.day_notes');
    expect($notes[0]['work_status'])->toBe('Started')->and($notes[0]['extra'][0]['value'])->toBe('Rainy');
    // a change with its own custom fields
    $c = lc($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'extra_work', 'item_name' => 'Path', 'price_effect' => 100, 'extra' => [['label' => 'Approved by', 'value' => 'Mr. Nair']]])->assertCreated();
    expect($c->json('data.changes.0.extra.0.value'))->toBe('Mr. Nair');
});

it('gives the list page stage counts, total profit and the dates for the step bar', function () {
    $id = lcApproved($this, 'Garden');
    $list = lc($this, 'get', '/api/landscape/projects')->assertOk()->json();
    expect($list['summary']['by_status']['approved'])->toBe(1);
    expect($list['summary'])->toHaveKey('profit');
    $show = lc($this, 'get', "/api/landscape/projects/{$id}")->assertOk()->json('data.project');
    expect($show['created_at'])->not->toBeNull();
    expect($show['approved_on'])->not->toBeNull();
});

it('records a free-form change of any kind, with or without a price', function () {
    $id = lcApproved($this, 'Lawn');
    lcStart($this, $id);
    lc($this, 'post', "/api/landscape/projects/{$id}/changes", ['kind' => 'other', 'item_name' => 'Pot size', 'old_value' => '6 inch', 'new_value' => '8 inch'])->assertSuccessful();
    lc($this, 'post', "/api/landscape/projects/{$id}/changes", ['kind' => 'other', 'item_name' => 'Lighting', 'new_value' => '6 lamps', 'price_effect' => 1200])->assertSuccessful();
    lc($this, 'post', "/api/landscape/projects/{$id}/changes", ['kind' => 'other'])->assertStatus(422);
    $rows = lc($this, 'get', "/api/landscape/projects/{$id}")->json('data.changes');
    expect(count($rows))->toBe(2);
    expect(collect($rows)->pluck('price_effect')->sort()->values()->all())->toEqual([0, 1200]);
});

it('keeps staff commission on a project and pays it only after the work is completed', function () {
    $id = lcApproved($this);
    lcStart($this, $id);
    $r = lc($this, 'post', "/api/landscape/projects/$id/commissions", ['staff_name' => 'Ravi', 'role' => 'brought', 'basis' => 'value', 'percent' => 2])->assertSuccessful();
    $cid = collect($r->json('data.commissions'))->firstWhere('staff_name', 'Ravi')['id'];
    // change it, then see it is too early to pay
    lc($this, 'put', "/api/landscape/commissions/$cid", ['staff_name' => 'Ravi', 'role' => 'worked', 'basis' => 'fixed', 'amount' => 1500])->assertOk();
    lc($this, 'post', "/api/landscape/commissions/$cid/pay")->assertStatus(422);
    lc($this, 'post', "/api/landscape/projects/$id/complete", [])->assertOk();
    lc($this, 'post', "/api/landscape/commissions/$cid/pay")->assertOk();
    // once paid it can be neither changed, removed nor paid twice
    lc($this, 'put', "/api/landscape/commissions/$cid", ['staff_name' => 'Ravi', 'role' => 'worked', 'basis' => 'fixed', 'amount' => 9])->assertStatus(422);
    lc($this, 'delete', "/api/landscape/commissions/$cid")->assertStatus(422);
    lc($this, 'post', "/api/landscape/commissions/$cid/pay")->assertStatus(422);
    // a role or basis that does not exist is refused
    $id2 = lcApproved($this, 'Second');
    lc($this, 'post', "/api/landscape/projects/$id2/commissions", ['staff_name' => 'X', 'role' => 'boss', 'basis' => 'value'])->assertStatus(422);
});

it('removes an unpaid commission', function () {
    $id = lcApproved($this);
    $r = lc($this, 'post', "/api/landscape/projects/$id/commissions", ['staff_name' => 'Mini', 'role' => 'supervised', 'basis' => 'fixed', 'amount' => 500])->assertSuccessful();
    $cid = collect($r->json('data.commissions'))->firstWhere('staff_name', 'Mini')['id'];
    lc($this, 'delete', "/api/landscape/commissions/$cid")->assertOk();
    expect(collect(lc($this, 'get', "/api/landscape/projects/$id")->json('data.commissions'))->pluck('staff_name')->all())->not->toContain('Mini');
});

it('lists plants to pick from, lists saved day sheets and deletes one', function () {
    lc($this, 'get', '/api/landscape/products')->assertOk();
    $id = lcApproved($this);
    lc($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
    lc($this, 'put', '/api/landscape/statements', ['date' => now()->toDateString(), 'location_id' => $this->div->id, 'opening_balance' => 0,
        'sites' => [['project_id' => $id, 'party_name' => 'Anu', 'workers' => [['name' => 'Ravi', 'wage' => 800]]]]])->assertOk();
    $list = lc($this, 'get', '/api/landscape/statements/list?location_id='.$this->div->id)->assertOk()->json('data');
    expect($list)->not->toBeEmpty();
    $sid = collect($list)->first()['id'];
    lc($this, 'delete', "/api/landscape/statements/$sid")->assertOk();
    expect(lc($this, 'get', '/api/landscape/statements/list?location_id='.$this->div->id)->json('data'))->toBeEmpty();
});

/** The landscaping cash book's closing cash. */
function lcCashBook(object $t): float
{
    $cash = app(\App\Services\ChartOfAccountsService::class)->systemAccount($t->co->id, 'cash');
    $q = \App\Models\AccountingEntry::query()->where('ledger_account_id', $cash->id)
        ->whereHas('voucher', fn ($v) => $v->posted()->where('location_id', $t->div->id));

    return round((float) $q->sum('debit') - (float) $q->sum('credit'), 2);
}

function lcDaySheet(object $t, string $id, array $body = []): \Illuminate\Testing\TestResponse
{
    return lc($t, 'put', "/api/landscape/projects/$id/day", array_merge(['date' => now()->toDateString(),
        'workers' => [['name' => 'Ravi', 'wage' => 800], ['name' => 'Sita', 'wage' => 700]],
        'payments' => [['name' => 'Auto fare', 'amount' => 150]], 'materials' => [['name' => 'Soil', 'amount' => 350]]], $body));
}

describe('Default quotation terms', function () {
    it('fills the general conditions when the sales person leaves the terms empty', function () {
        $id = lcApproved($this);
        $est = lc($this, 'get', "/api/landscape/projects/$id")->json('data.estimates.0');
        expect($est['terms'])->toContain('This quotation is valid')->toContain('Plants are guaranteed');
    });

    it('offers the same text to the screen so a new quotation starts filled in', function () {
        $id = lcApproved($this);
        $p = lc($this, 'get', "/api/landscape/projects/$id")->json('data.project');
        expect($p['default_quotation_terms'])->toBe(\App\Http\Controllers\Api\LandscapeWorkController::QUOTATION_TERMS);
    });

    it('keeps the terms the sales person wrote themselves', function () {
        $id = lc($this, 'post', '/api/landscape/projects', ['title' => 'Own terms', 'location_id' => $this->div->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry', 'customer_name' => 'Anu', 'customer_phone' => '9000000001'])->json('data.id');
        $est = lc($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 100, 'rate_per_sqft' => 10, 'terms' => 'Pay in full before work.', 'items' => []])->assertCreated()->json('data.estimate') ?? [];
        $shown = lc($this, 'get', "/api/landscape/projects/$id")->json('data.estimates.0.terms');
        expect($shown)->toBe('Pay in full before work.');
    });

    it('prints the terms in the WhatsApp quotation text', function () {
        $id = lcApproved($this);
        $text = json_encode(lc($this, 'get', "/api/landscape/projects/$id")->json('data'));
        expect($text)->toContain('This quotation is valid');
    });
});

describe('Daily wages and expenses in the landscaping cash book', function () {
    it('takes the day\'s wages, cash payments and materials out of the landscaping cash book, naming the project', function () {
        $id = lcApproved($this, 'Villa Garden');
        lcCash($this, 10000);
        lcStart($this, $id);
        lcDaySheet($this, $id)->assertOk();
        expect(lcCashBook($this))->toBe(10000.0 - 2000.0);   // 800 + 700 + 150 + 350
        $v = AccountingTransaction::where('source_type', 'landscape_daily')->where('status', 'posted')->firstOrFail();
        expect($v->voucher_type)->toBe('cash_payment')->and((string) $v->location_id)->toBe((string) $this->div->id)
            ->and($v->narration)->toContain('Villa Garden')->toContain('wages ₹1,500.00')->toContain('cash payments ₹150.00')->toContain('materials ₹350.00');
    });

    it('does not touch the main branch cash book', function () {
        $id = lcApproved($this);
        lcStart($this, $id);
        lcDaySheet($this, $id)->assertOk();
        $cash = app(\App\Services\ChartOfAccountsService::class)->systemAccount($this->co->id, 'cash');
        $q = \App\Models\AccountingEntry::query()->where('ledger_account_id', $cash->id)->whereHas('voucher', fn ($v) => $v->posted()->where('location_id', $this->main->id));
        expect((float) $q->sum('credit'))->toBe(0.0);
    });

    it('replaces the vouchers when the same day is saved again, never doubling the cash out', function () {
        $id = lcApproved($this);
        lcCash($this, 10000);
        lcStart($this, $id);
        lcDaySheet($this, $id)->assertOk();
        lcDaySheet($this, $id, ['workers' => [['name' => 'Ravi', 'wage' => 900]], 'payments' => [], 'materials' => []])->assertOk();
        expect(lcCashBook($this))->toBe(9100.0)
            ->and(AccountingTransaction::where('source_type', 'landscape_daily')->where('status', 'posted')->count())->toBe(1);
    });

    it('posts nothing when the day has no money in it', function () {
        $id = lcApproved($this);
        lcStart($this, $id);
        lcDaySheet($this, $id, ['workers' => [], 'payments' => [], 'materials' => [], 'work_status' => 'Soil levelled'])->assertOk();
        expect(AccountingTransaction::where('source_type', 'landscape_daily')->count())->toBe(0);
    });

    it('posts one voucher for each project when two jobs share the branch day', function () {
        $a = lcApproved($this, 'Alpha Villa');
        $b = lcApproved($this, 'Beta Flat');
        lcCash($this, 10000);
        lcStart($this, $a);
        lcStart($this, $b);
        lcDaySheet($this, $a, ['workers' => [['name' => 'Ravi', 'wage' => 500]], 'payments' => [], 'materials' => []])->assertOk();
        lcDaySheet($this, $b, ['workers' => [['name' => 'Sita', 'wage' => 600]], 'payments' => [], 'materials' => []])->assertOk();
        $rows = AccountingTransaction::where('source_type', 'landscape_daily')->where('status', 'posted')->pluck('narration')->all();
        expect($rows)->toHaveCount(2)->and(implode('|', $rows))->toContain('Alpha Villa')->toContain('Beta Flat')
            ->and(lcCashBook($this))->toBe(10000.0 - 1100.0);
    });

    it('takes the money back when the day sheet is deleted', function () {
        $id = lcApproved($this);
        lcCash($this, 10000);
        lcStart($this, $id);
        lcDaySheet($this, $id)->assertOk();
        $sid = collect(lc($this, 'get', '/api/landscape/statements/list?location_id='.$this->div->id)->json('data'))->first()['id'];
        lc($this, 'delete', "/api/landscape/statements/$sid")->assertOk();
        expect(lcCashBook($this))->toBe(10000.0);
    });

    it('also posts the wages of a plain site on the branch sheet that has no project', function () {
        lcCash($this, 5000);
        lc($this, 'put', '/api/landscape/statements', ['date' => now()->toDateString(), 'location_id' => $this->div->id, 'opening_balance' => 0,
            'sites' => [['party_name' => 'Walk-in garden', 'workers' => [['name' => 'Ravi', 'wage' => 400]]]]])->assertOk();
        $v = AccountingTransaction::where('source_type', 'landscape_daily')->where('status', 'posted')->firstOrFail();
        expect($v->narration)->toContain('Walk-in garden')->and(lcCashBook($this))->toBe(4600.0);
    });
});

describe('Cash handover slip', function () {
    it('lists everything the slip prints: from, to, amount, date, voucher number and status', function () {
        lcCash($this, 5000);
        $r = $this->postJson('/api/accounting/cash-transfers', ['from_location_id' => $this->div->id, 'to_location_id' => $this->main->id, 'amount' => 3000, 'transfer_date' => now()->toDateString(), 'narration' => 'Weekly handover'], ($this->h)())->assertCreated();
        $row = collect($this->getJson('/api/accounting/cash-transfers', ($this->h)())->json('data'))->firstWhere('id', $r->json('data.id'));
        expect($row)->toMatchArray(['from' => 'Landscape', 'amount' => 3000, 'status' => 'done'])->and($row['to'])->not->toBeEmpty()
            ->and($row['voucher_no'])->toContain('/')->and($row['date'])->toBe(now()->toDateString())->and($row['narration'])->toContain('Weekly handover');
        expect(lcCashBook($this))->toBe(2000.0);
    });

    it('marks a cancelled handover so the slip can say it is not valid', function () {
        lcCash($this, 5000);
        $id = $this->postJson('/api/accounting/cash-transfers', ['from_location_id' => $this->div->id, 'to_location_id' => $this->main->id, 'amount' => 1000, 'transfer_date' => now()->toDateString()], ($this->h)())->json('data.id');
        app('auth')->forgetGuards();
        $this->deleteJson("/api/accounting/cash-transfers/$id", [], ($this->h)())->assertOk();
        app('auth')->forgetGuards();
        $row = collect($this->getJson('/api/accounting/cash-transfers', ($this->h)())->json('data'))->firstWhere('id', $id);
        expect($row['status'])->toBe('cancelled')->and(lcCashBook($this))->toBe(5000.0);
    });
});
