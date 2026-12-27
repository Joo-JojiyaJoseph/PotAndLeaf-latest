<?php

/** Client list of 23 Dec 2026: minimal enquiry, safe project edits, extra expenses, final bill lines, completion details, branch funds with acceptance. */

use App\Models\AccountingTransaction;
use App\Models\Company;
use App\Models\Location;
use App\Models\Permission;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Role;
use App\Models\User;
use App\Services\WhatsApp\WhatsAppService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->seedPermissions();
    $this->co = Company::create(['name' => 'Cheerakuzhy', 'code' => 'CK'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
    $this->main = Location::where('company_id', $this->co->id)->where('is_default', true)->firstOrFail();
    $this->div = Location::create(['company_id' => $this->co->id, 'name' => 'Landscape', 'code' => 'LS', 'type' => 'shop', 'is_default' => false, 'is_active' => true, 'is_landscape' => true]);
    $this->su = User::factory()->create(['email' => 'su@t.test', 'is_super_admin' => true, 'is_active' => true]);
    $this->h = fn () => ['Authorization' => 'Bearer '.$this->su->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $this->co->id, 'Accept' => 'application/json'];
    app(\App\Services\SettingsService::class)->setMany($this->co->id, ['landscape_report_whatsapp_phones' => '9876543210, 9123456789']);
    $this->rose = Product::create(['company_id' => $this->co->id, 'sku' => 'ROSE', 'name' => 'Rose', 'gst_rate' => 0, 'mrp' => 100, 'cost_price' => 30, 'retail_price' => 80, 'wholesale_price' => 60, 'dealer_price' => 50, 'current_stock' => 50, 'reorder_level' => 1, 'status' => 'active']);
});

function l3(object $t, string $method, string $url, array $body = []): \Illuminate\Testing\TestResponse
{
    app('auth')->forgetGuards();

    return $method === 'get' ? $t->getJson($url, ($t->h)()) : $t->{$method.'Json'}($url, $body, ($t->h)());
}

function l3Project(object $t, array $extra = []): string
{
    return l3($t, 'post', '/api/landscape/projects', array_merge(['title' => 'Villa', 'location_id' => $t->div->id, 'service_type' => 'outdoor_landscaping', 'customer_name' => 'Anu', 'customer_phone' => '9000000001'], $extra))->assertCreated()->json('data.id');
}

function l3Approve(object $t, string $id, array $est = []): array
{
    $e = l3($t, 'post', "/api/landscape/projects/$id/estimates", array_merge(['area_sqft' => 1000, 'rate_per_sqft' => 50, 'items' => []], $est))->assertCreated()->json('data.estimates.0');
    l3($t, 'post', "/api/landscape/estimates/{$e['id']}/approve")->assertOk();

    return $e;
}

function l3Cash(object $t, float $amount, ?string $location = null): void
{
    $v = app(\App\Services\AccountingEngine::class)->post($t->co->id, [
        'voucher_type' => 'cash_receipt', 'voucher_date' => now()->toDateString(), 'amount' => $amount,
        'counterpart_account_id' => app(\App\Services\ChartOfAccountsService::class)->systemAccount($t->co->id, 'customer_advance')->id,
        'narration' => 'Opening cash', 'source_type' => 'manual',
    ], $t->su->id);
    $v->forceFill(['location_id' => $location ?? $t->div->id])->save();
}

function l3Book(object $t, string $location): float
{
    $cash = app(\App\Services\ChartOfAccountsService::class)->systemAccount($t->co->id, 'cash');
    $q = \App\Models\AccountingEntry::query()->where('ledger_account_id', $cash->id)->whereHas('voucher', fn ($v) => $v->posted()->where('location_id', $location));

    return round((float) $q->sum('debit') - (float) $q->sum('credit'), 2);
}

describe('Enquiry with the basic details only', function () {
    it('makes a project from the basic details with no dates, amounts or status', function () {
        $id = l3Project($this);
        $p = l3($this, 'get', "/api/landscape/projects/$id")->json('data.project');
        expect($p['status'])->toBe('enquiry')->and($p['start_date'])->toBeNull()->and($p['end_date'])->toBeNull()->and($p['quoted_amount'])->toEqual(0.0)->and($p['plan_type'])->toBe('none');
    });

    it('lets a branch with one landscape division be chosen without the form asking for it', function () {
        $r = l3($this, 'get', '/api/landscape/form-data')->assertOk();
        expect($r->json('data.divisions'))->toHaveCount(1);
    });

    it('keeps the enquiry pictures that are sent right after the project is made', function () {
        \Illuminate\Support\Facades\Storage::fake('public');
        $id = l3Project($this);
        l3($this, 'post', "/api/landscape/projects/$id/plan-files", ['file' => \Illuminate\Http\UploadedFile::fake()->image('garden-3d.png')])->assertSuccessful();
        l3($this, 'post', "/api/landscape/projects/$id/plan-files", ['file' => \Illuminate\Http\UploadedFile::fake()->image('garden-2d.jpg')])->assertSuccessful();
        $p = l3($this, 'get', "/api/landscape/projects/$id")->json('data.project');
        expect($p['plan_files'])->toHaveCount(2)->and($p['cover'])->not->toBeNull();
    });
});

describe('Editing a project never changes the area by accident', function () {
    it('changes only the fields that were sent', function () {
        $id = l3Project($this, ['site_area_sqft' => 1000, 'plan_type' => '3d', 'requirements' => 'Lawn']);
        l3($this, 'put', "/api/landscape/projects/$id", ['title' => 'Villa garden'])->assertOk();
        $p = l3($this, 'get', "/api/landscape/projects/$id")->json('data.project');
        expect($p['title'])->toBe('Villa garden')->and($p['site_area_sqft'])->toEqual(1000.0)->and($p['plan_type'])->toBe('3d')->and($p['requirements'])->toBe('Lawn');
    });

    it('changes the area only when the area is sent', function () {
        $id = l3Project($this, ['site_area_sqft' => 1000]);
        l3($this, 'put', "/api/landscape/projects/$id", ['site_area_sqft' => 1250])->assertOk();
        expect(l3($this, 'get', "/api/landscape/projects/$id")->json('data.project.site_area_sqft'))->toEqual(1250.0);
    });

    it('still refuses a wrong value', function () {
        $id = l3Project($this);
        l3($this, 'put', "/api/landscape/projects/$id", ['site_area_sqft' => -5])->assertStatus(422);
        l3($this, 'put', "/api/landscape/projects/$id", ['status' => 'flying'])->assertStatus(422);
    });

    it('shows one current area: the latest area change, else the approved quotation, else the enquiry', function () {
        $id = l3Project($this, ['site_area_sqft' => 800]);
        expect(l3($this, 'get', "/api/landscape/projects/$id")->json('data.project.current_area_sqft'))->toEqual(800.0);
        l3Approve($this, $id);   // quotation says 1,000 sq ft
        expect(l3($this, 'get', "/api/landscape/projects/$id")->json('data.project.current_area_sqft'))->toEqual(1000.0);
        l3($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
        l3($this, 'post', "/api/landscape/projects/$id/start")->assertOk();
        l3($this, 'post', "/api/landscape/projects/$id/changes", ['kind' => 'area', 'new_area' => 1200, 'area_unit' => 'sqft', 'reason' => 'Lawn extended'])->assertSuccessful();
        $p = l3($this, 'get', "/api/landscape/projects/$id")->json('data.project');
        expect($p['current_area_sqft'])->toEqual(1200.0)->and($p['site_area_sqft'])->toEqual(800.0);   // the enquiry figure is left alone
    });
});

describe('Advance from the customer', function () {
    it('can be taken before the quotation is approved, in cash to the landscaping cash book', function () {
        $id = l3Project($this);
        l3($this, 'post', "/api/landscape/projects/$id/payments", ['amount' => 5000, 'mode' => 'cash', 'note' => 'Advance'])->assertSuccessful();
        expect(l3Book($this, $this->div->id))->toEqual(5000.0);
        expect(l3($this, 'get', "/api/landscape/projects/$id")->json('data.payments'))->toHaveCount(1);
    });
});

describe('Additional expenses on the quotation', function () {
    it('adds named expense lines into the quotation total and keeps them as lines', function () {
        $id = l3Project($this);
        $e = l3($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 100, 'rate_per_sqft' => 10, 'gst_percent' => 10, 'items' => [],
            'extra_charges' => [['label' => 'Site visit', 'amount' => 200], ['label' => 'Transport', 'amount' => 300], ['label' => 'Nothing', 'amount' => 0]]])->assertCreated()->json('data.estimates.0');
        expect($e['other_charge'])->toEqual(500.0)->and($e['subtotal'])->toEqual(1500.0)->and($e['total'])->toEqual(1650.0)
            ->and(collect($e['extra_charges'])->pluck('label')->all())->toBe(['Site visit', 'Transport']);
    });

    it('replaces the lines when the quotation is edited, and removing them removes the amount', function () {
        $id = l3Project($this);
        $e = l3($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 100, 'rate_per_sqft' => 10, 'items' => [], 'extra_charges' => [['label' => 'Permit', 'amount' => 400]]])->json('data.estimates.0');
        $e2 = l3($this, 'put', "/api/landscape/estimates/{$e['id']}", ['area_sqft' => 100, 'rate_per_sqft' => 10, 'items' => [], 'extra_charges' => []])->assertOk()->json('data.estimates.0');
        expect($e2['other_charge'])->toEqual(0.0)->and($e2['total'])->toEqual(1000.0)->and($e2['extra_charges'])->toBe([]);
    });

    it('still takes the old single other-charge figure when no lines are sent', function () {
        $id = l3Project($this);
        $e = l3($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 100, 'rate_per_sqft' => 10, 'other_charge' => 250, 'items' => []])->json('data.estimates.0');
        expect($e['other_charge'])->toEqual(250.0)->and($e['total'])->toEqual(1250.0);
    });
});

describe('Final bill lines and work completion details', function () {
    function l3Finish(object $t, array $body = []): array
    {
        $id = l3Project($t);
        l3Approve($t, $id);
        l3($t, 'post', "/api/landscape/projects/$id/sign")->assertOk();
        l3($t, 'post', "/api/landscape/projects/$id/start")->assertOk();
        l3($t, 'post', "/api/landscape/projects/$id/entries", ['work_date' => now()->toDateString(), 'type' => 'labour', 'name' => 'Team', 'qty' => 2, 'rate' => 800])->assertCreated();

        return [$id, l3($t, 'post', "/api/landscape/projects/$id/complete", array_merge(['completion_note' => 'Garden finished'], $body))];
    }

    it('adds and takes off several named lines on the final bill', function () {
        $this->mock(WhatsAppService::class, fn ($m) => $m->shouldReceive('sendMessage')->andReturn(['success' => true, 'message' => 'ok', 'provider' => 'stub']));
        [$id, $r] = l3Finish($this, ['bill_lines' => [['kind' => 'add', 'label' => 'Extra soil', 'amount' => 500], ['kind' => 'add', 'label' => 'Transport', 'amount' => 200], ['kind' => 'less', 'label' => 'Goodwill', 'amount' => 100], ['kind' => 'add', 'label' => 'Empty', 'amount' => 0]]]);
        $r->assertOk();
        $p = l3($this, 'get', "/api/landscape/projects/$id")->json('data');
        expect($p['project']['extra_amount'])->toEqual(700.0)->and($p['project']['final_discount'])->toEqual(100.0)->and($p['project']['bill_lines'])->toHaveCount(3)
            ->and($p['project']['extra_note'])->toBe('Extra soil; Transport')->and($p['report']['contract_value'])->toEqual(50600.0);   // 50,000 + 700 − 100
    });

    it('completes with no bill lines at all', function () {
        $this->mock(WhatsAppService::class, fn ($m) => $m->shouldReceive('sendMessage')->andReturn(['success' => true, 'message' => 'ok', 'provider' => 'stub']));
        [$id, $r] = l3Finish($this);
        $r->assertOk();
        expect(l3($this, 'get', "/api/landscape/projects/$id")->json('data.report.contract_value'))->toEqual(50000.0);
    });

    it('sends the completion details and then the profit statement to both management numbers', function () {
        $sent = [];
        $this->mock(WhatsAppService::class, function ($m) use (&$sent) {
            $m->shouldReceive('sendMessage')->andReturnUsing(function ($to, $msg) use (&$sent) { $sent[] = [$to, $msg]; return ['success' => true, 'message' => 'ok', 'provider' => 'stub']; });
        });
        [$id, $r] = l3Finish($this, ['completion_details' => ['done_on' => '2026-12-24', 'handed_to' => 'Mr Nair', 'remarks' => 'Customer happy', 'final_area_sqft' => 1010]]);
        $r->assertOk();
        $info = collect($sent)->filter(fn ($s) => str_contains($s[1], 'Work completed') && ! str_contains($s[0], '9000000001'));
        expect($info)->toHaveCount(2);
        expect($info->first()[1])->toContain('Garden finished')->toContain('Handed over to: Mr Nair')->toContain('Remarks: Customer happy')->toContain('Final measured area: 1,010.00 sq ft')->toContain('Balance to collect')->not->toContain('Profit');
        expect(collect($sent)->filter(fn ($s) => str_contains($s[1], 'profit statement')))->toHaveCount(2);
        expect(l3($this, 'get', "/api/landscape/projects/$id")->json('data.project.completion_details.handed_to'))->toBe('Mr Nair');
    });

    it('never sends the completion details to the customer, and a WhatsApp failure does not stop the completion', function () {
        $sent = [];
        $this->mock(WhatsAppService::class, function ($m) use (&$sent) {
            $m->shouldReceive('sendMessage')->andReturnUsing(function ($to, $msg) use (&$sent) { $sent[] = [$to, $msg]; return ['success' => false, 'message' => 'down', 'provider' => 'stub']; });
        });
        [$id, $r] = l3Finish($this);
        $r->assertOk();
        expect(collect($sent)->filter(fn ($s) => str_contains($s[0], '9000000001') && str_contains($s[1], 'Remarks')))->toHaveCount(0);
        expect(l3($this, 'get', "/api/landscape/projects/$id")->json('data.project.status'))->toBe('completed');
    });
});

describe('Plants: branch first, stock at that branch', function () {
    it('lists the stock of each plant branch by branch', function () {
        ProductBatch::create(['company_id' => $this->co->id, 'product_id' => $this->rose->id, 'location_id' => null, 'batch_no' => 'R1', 'barcode' => 'BC-R1', 'qty' => 50, 'remaining_qty' => 50, 'cost_price' => 30, 'status' => 'active', 'received_at' => now()]);
        $rows = l3($this, 'get', '/api/landscape/products')->assertOk()->json('data');
        $rose = collect($rows)->firstWhere('name', 'Rose');
        expect($rose)->toHaveKey('stocks')->and($rose['stocks'])->toBeArray();
    });
});

describe('Daily expenses name each item in the landscaping cash book', function () {
    it('writes every wage and expense with its amount in the voucher text', function () {
        $id = l3Project($this);
        l3Approve($this, $id);
        l3Cash($this, 10000);
        l3($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
        l3($this, 'post', "/api/landscape/projects/$id/start")->assertOk();
        l3($this, 'put', "/api/landscape/projects/$id/day", ['date' => now()->toDateString(), 'workers' => [['name' => 'Ravi', 'wage' => 800]], 'payments' => [['name' => 'Petrol', 'amount' => 300], ['name' => 'Food', 'amount' => 150]], 'materials' => []])->assertOk();
        $v = AccountingTransaction::where('source_type', 'landscape_daily')->where('status', 'posted')->firstOrFail();
        expect($v->narration)->toContain('Ravi 800.00')->toContain('Petrol 300.00')->toContain('Food 150.00')->and(l3Book($this, $this->div->id))->toEqual(10000.0 - 1250.0);
    });

    it('accepts petrol, food and site visit as petty cash spend types', function () {
        $id = l3Project($this);
        l3Approve($this, $id);
        l3Cash($this, 10000);
        l3($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
        l3($this, 'post', "/api/landscape/projects/$id/start")->assertOk();
        $row = l3($this, 'post', '/api/landscape/petty-cash', ['scope' => 'project', 'project_id' => $id, 'amount' => 1000])->assertCreated()->json('data');
        foreach (['fuel', 'food', 'site_visit'] as $cat) {
            l3($this, 'post', "/api/landscape/petty-cash/{$row['id']}/spend", ['amount' => 100, 'what' => ucfirst($cat), 'category' => $cat])->assertSuccessful();
        }
        l3($this, 'post', "/api/landscape/petty-cash/{$row['id']}/spend", ['amount' => 100, 'what' => 'x', 'category' => 'jewellery'])->assertStatus(422);
    });
});

describe('Branch funds: the receiving branch accepts the cash', function () {
    function l3Send(object $t, array $body = []): \Illuminate\Testing\TestResponse
    {
        return l3($t, 'post', '/api/accounting/cash-transfers', array_merge(['from_location_id' => $t->main->id, 'to_location_id' => $t->div->id, 'amount' => 3000, 'transfer_date' => now()->toDateString(), 'needs_acceptance' => true], $body));
    }

    it('takes the cash out of the sender now and puts it in the receiver only when accepted', function () {
        l3Cash($this, 10000, $this->main->id);
        $g = l3Send($this)->assertCreated()->json('data.id');
        expect(l3Book($this, $this->main->id))->toEqual(7000.0)->and(l3Book($this, $this->div->id))->toEqual(0.0);
        $row = collect(l3($this, 'get', '/api/accounting/cash-transfers')->json('data'))->firstWhere('id', $g);
        expect($row['status'])->toBe('pending')->and($row['can_accept'])->toBeTrue()->and($row['voucher_no'])->toContain('waiting');
        l3($this, 'post', "/api/accounting/cash-transfers/$g/accept")->assertOk();
        expect(l3Book($this, $this->div->id))->toEqual(3000.0)->and(l3Book($this, $this->main->id))->toEqual(7000.0);
        $row = collect(l3($this, 'get', '/api/accounting/cash-transfers')->json('data'))->firstWhere('id', $g);
        expect($row['status'])->toBe('done')->and($row['can_accept'])->toBeFalse();
    });

    it('gives the cash back to the sender when the receiver refuses', function () {
        l3Cash($this, 10000, $this->main->id);
        $g = l3Send($this)->json('data.id');
        l3($this, 'post', "/api/accounting/cash-transfers/$g/reject", ['reason' => 'Wrong amount'])->assertOk();
        expect(l3Book($this, $this->main->id))->toEqual(10000.0)->and(l3Book($this, $this->div->id))->toEqual(0.0);
        $row = collect(l3($this, 'get', '/api/accounting/cash-transfers')->json('data'))->firstWhere('id', $g);
        expect($row['status'])->toBe('rejected')->and($row['decision_note'])->toBe('Wrong amount');
    });

    it('cannot be accepted twice or accepted after it was refused', function () {
        l3Cash($this, 10000, $this->main->id);
        $g = l3Send($this)->json('data.id');
        l3($this, 'post', "/api/accounting/cash-transfers/$g/accept")->assertOk();
        l3($this, 'post', "/api/accounting/cash-transfers/$g/accept")->assertStatus(422);
        l3($this, 'post', "/api/accounting/cash-transfers/$g/reject")->assertStatus(422);
        expect(l3Book($this, $this->div->id))->toEqual(3000.0);
        $g2 = l3Send($this)->json('data.id');
        l3($this, 'post', "/api/accounting/cash-transfers/$g2/reject")->assertOk();
        l3($this, 'post', "/api/accounting/cash-transfers/$g2/accept")->assertStatus(422);
    });

    it('lets the sender cancel while it waits, which returns the cash', function () {
        l3Cash($this, 10000, $this->main->id);
        $g = l3Send($this)->json('data.id');
        l3($this, 'delete', "/api/accounting/cash-transfers/$g")->assertOk();
        expect(l3Book($this, $this->main->id))->toEqual(10000.0);
        $row = collect(l3($this, 'get', '/api/accounting/cash-transfers')->json('data'))->firstWhere('id', $g);
        expect($row['status'])->toBe('cancelled');
        l3($this, 'post', "/api/accounting/cash-transfers/$g/accept")->assertStatus(422);
    });

    it('still moves the cash at once when no acceptance is asked for', function () {
        l3Cash($this, 10000, $this->main->id);
        l3Send($this, ['needs_acceptance' => false])->assertCreated();
        expect(l3Book($this, $this->main->id))->toEqual(7000.0)->and(l3Book($this, $this->div->id))->toEqual(3000.0);
    });

    it('marks petty cash for expenses in the note', function () {
        l3Cash($this, 10000, $this->main->id);
        $g = l3Send($this, ['purpose' => 'petty_cash', 'narration' => 'December'])->json('data.id');
        $row = collect(l3($this, 'get', '/api/accounting/cash-transfers')->json('data'))->firstWhere('id', $g);
        expect($row['purpose'])->toBe('petty_cash')->and($row['narration'])->toContain('Petty cash for expenses')->toContain('December');
    });

    it('lets only the receiving branch decide, and only its own branch send', function () {
        l3Cash($this, 10000, $this->main->id);
        $g = l3Send($this)->json('data.id');
        $role = Role::create(['name' => 'Branch', 'slug' => 'branch-x', 'is_system' => false]);
        $role->permissions()->sync(Permission::pluck('id'));
        $mk = function (string $mail, string $loc) use ($role) {
            $u = User::factory()->create(['email' => $mail, 'is_super_admin' => false, 'is_active' => true]);
            $u->companies()->attach($this->co->id, ['is_default' => true, 'location_id' => $loc]);
            $u->roles()->attach($role->id, ['company_id' => $this->co->id]);

            return fn () => ['Authorization' => 'Bearer '.$u->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $this->co->id, 'Accept' => 'application/json'];
        };
        $mainUser = $mk('m@t.test', $this->main->id);
        $landUser = $mk('l@t.test', $this->div->id);
        app('auth')->forgetGuards();
        $this->postJson("/api/accounting/cash-transfers/$g/accept", [], $mainUser())->assertForbidden();   // the sender cannot accept its own cash
        app('auth')->forgetGuards();
        $rows = $this->getJson('/api/accounting/cash-transfers', $landUser())->assertOk()->json('data');
        expect(collect($rows)->firstWhere('id', $g)['can_accept'])->toBeTrue();
        app('auth')->forgetGuards();
        $this->postJson('/api/accounting/cash-transfers', ['from_location_id' => $this->main->id, 'to_location_id' => $this->div->id, 'amount' => 10, 'transfer_date' => now()->toDateString()], $landUser())->assertStatus(422);
        app('auth')->forgetGuards();
        $this->postJson("/api/accounting/cash-transfers/$g/accept", [], $landUser())->assertOk();
        expect(l3Book($this, $this->div->id))->toEqual(3000.0);
    });

    it('lets head office send between the branches of a company other than the one selected at the top', function () {
        $other = Company::create(['name' => 'Agro Supplies', 'code' => 'AG'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
        l3Cash($this, 10000, $this->main->id);
        app('auth')->forgetGuards();
        $headers = ['Authorization' => 'Bearer '.$this->su->createToken('t2')->plainTextToken, 'X-Company-Id' => (string) $other->id, 'Accept' => 'application/json'];
        $this->postJson('/api/accounting/cash-transfers', ['from_location_id' => $this->main->id, 'to_location_id' => $this->div->id, 'amount' => 1000, 'transfer_date' => now()->toDateString(), 'needs_acceptance' => false], $headers)->assertCreated();
        expect(l3Book($this, $this->div->id))->toEqual(1000.0);
    });
});
