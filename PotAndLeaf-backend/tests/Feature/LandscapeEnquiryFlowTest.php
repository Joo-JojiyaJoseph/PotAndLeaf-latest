<?php

use App\Models\Company;
use App\Models\Location;
use App\Models\User;
use App\Services\WhatsApp\WhatsAppService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->seedPermissions();
    $this->co = Company::create(['name' => 'Cheerakuzhy', 'code' => 'CK'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
    $this->div = Location::create(['company_id' => $this->co->id, 'name' => 'Landscape', 'code' => 'LS', 'type' => 'shop', 'is_default' => false, 'is_active' => true, 'is_landscape' => true]);
    $this->su = User::factory()->create(['email' => 'su@t.test', 'is_super_admin' => true, 'is_active' => true]);
    $this->h = fn () => ['Authorization' => 'Bearer '.$this->su->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $this->co->id, 'Accept' => 'application/json'];
    app(\App\Services\SettingsService::class)->setMany($this->co->id, ['landscape_report_whatsapp_phones' => '9876543210, 9123456789']);
});

function lsCall(object $t, string $method, string $url, array $body = []): \Illuminate\Testing\TestResponse
{
    app('auth')->forgetGuards();

    return $method === 'get' ? $t->getJson($url, ($t->h)()) : $t->{$method.'Json'}($url, $body, ($t->h)());
}

function lsProject(object $t): string
{
    return lsCall($t, 'post', '/api/landscape/projects', [
        'title' => 'Villa garden', 'location_id' => $t->div->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry',
        'customer_name' => 'Anu', 'customer_phone' => '9000000001', 'lead_source' => 'Instagram', 'plan_type' => '3d',
        'requirements' => 'Party lawn for 100 guests', 'items_needed' => '10 rose, 10 ixora, 10 mango', 'site_area_sqft' => 2400,
    ])->assertCreated()->json('data.id');
}

it('keeps what the customer asked for at the enquiry', function () {
    $id = lsProject($this);
    $p = lsCall($this, 'get', '/api/landscape/projects/'.$id)->assertOk()->json('data.project');
    expect($p['lead_source'])->toBe('Instagram')->and($p['plan_type'])->toBe('3d')->and($p['requirements'])->toBe('Party lawn for 100 guests')->and($p['items_needed'])->toContain('mango');
});

it('rejects a bad plan type', function () {
    lsCall($this, 'post', '/api/landscape/projects', ['title' => 'X', 'location_id' => $this->div->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry', 'plan_type' => '9d'])->assertStatus(422);
});

it('stores terms on the quotation, then a rejected one is revised into a new revision', function () {
    $this->mock(WhatsAppService::class, fn ($m) => $m->shouldReceive('sendMessage')->andReturn(['success' => true, 'message' => 'ok', 'provider' => 'stub']));
    $id = lsProject($this);
    $est = lsCall($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 100, 'rate_per_sqft' => 50, 'terms' => '50% advance', 'items' => []])->assertCreated()->json('data.estimates.0');
    expect($est['terms'])->toBe('50% advance')->and($est['revision'])->toBe(1);

    lsCall($this, 'post', "/api/landscape/estimates/{$est['id']}/send")->assertOk();
    $rej = lsCall($this, 'post', "/api/landscape/estimates/{$est['id']}/reject", ['reason' => 'Too costly'])->assertOk()->json('data.estimates.0');
    expect($rej['status'])->toBe('rejected')->and($rej['reject_reason'])->toBe('Too costly');
    // a rejected quotation cannot be sent again, nor approved by accident
    lsCall($this, 'post', "/api/landscape/estimates/{$est['id']}/send")->assertStatus(422);

    $rev = lsCall($this, 'post', "/api/landscape/estimates/{$est['id']}/revise")->assertCreated()->json('data');
    $latest = collect($rev['estimates'])->firstWhere('revision', 2);
    expect($latest['status'])->toBe('draft')->and($latest['terms'])->toBe('50% advance');
    expect(collect($rev['estimates'])->firstWhere('revision', 1)['status'])->toBe('superseded');

    // price negotiation: lower the new revision and approve it
    lsCall($this, 'put', "/api/landscape/estimates/{$latest['id']}", ['area_sqft' => 100, 'rate_per_sqft' => 40, 'terms' => '50% advance', 'items' => []])->assertOk();
    lsCall($this, 'post', "/api/landscape/estimates/{$latest['id']}/approve")->assertOk();
});

it('accepts a 3D plan picture and removes it again', function () {
    Storage::fake('public');
    $id = lsProject($this);
    $r = lsCall($this, 'post', "/api/landscape/projects/$id/plan-files", ['file' => UploadedFile::fake()->image('plan3d.png')])->assertCreated();
    $files = $r->json('data.project.plan_files');
    expect($files)->toHaveCount(1)->and($files[0]['name'])->toBe('plan3d.png');
    lsCall($this, 'post', "/api/landscape/projects/$id/plan-files", ['file' => UploadedFile::fake()->create('virus.exe', 10)])->assertStatus(422);
    lsCall($this, 'delete', "/api/landscape/projects/$id/plan-files", ['path' => $files[0]['path']])->assertOk();
    expect(lsCall($this, 'get', "/api/landscape/projects/$id")->json('data.project.plan_files'))->toBe([]);
});

it('sends the bill to the customer and the profit statement only to the management numbers when work completes', function () {
    $sent = [];
    $this->mock(WhatsAppService::class, function ($m) use (&$sent) {
        $m->shouldReceive('sendMessage')->andReturnUsing(function ($to, $msg) use (&$sent) { $sent[] = [$to, $msg]; return ['success' => true, 'message' => 'ok', 'provider' => 'stub']; });
    });
    $id = lsProject($this);
    $est = lsCall($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 100, 'rate_per_sqft' => 1000, 'items' => []])->assertCreated()->json('data.estimates.0');
    lsCall($this, 'post', "/api/landscape/estimates/{$est['id']}/approve")->assertOk();
    lsCall($this, 'put', "/api/landscape/projects/$id/work-order", ['advance_received' => 20000])->assertOk();
    lsCall($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
    lsCall($this, 'post', "/api/landscape/projects/$id/start")->assertOk();
    lsCall($this, 'post', "/api/landscape/projects/$id/entries", ['work_date' => now()->toDateString(), 'type' => 'labour', 'name' => 'Labour house', 'qty' => 5, 'rate' => 800])->assertCreated();
    lsCall($this, 'post', "/api/landscape/projects/$id/entries", ['work_date' => now()->toDateString(), 'type' => 'expense', 'category' => 'transport', 'name' => 'Diesel', 'qty' => 1, 'rate' => 1000])->assertCreated();
    $sent = [];
    $done = lsCall($this, 'post', "/api/landscape/projects/$id/complete", ['completion_note' => 'Handed over']);
    $done->assertOk();

    $bill = collect($sent)->first(fn ($s) => str_contains($s[0], '9000000001'));
    expect($bill)->not->toBeNull()->and($bill[1])->toContain('Balance to pay')->and($bill[1])->toContain('80,000.00')->not->toContain('Profit');
    $owners = collect($sent)->filter(fn ($s) => str_contains($s[1], 'profit statement'));
    expect($owners)->toHaveCount(2);
    expect($owners->first()[1])->toContain('Profit: ₹95,000.00');   // 100,000 income − 5,000 cost
    expect(collect($sent)->filter(fn ($s) => str_contains($s[0], '9000000001') && str_contains($s[1], 'profit statement')))->toHaveCount(0);
    expect(lsCall($this, 'get', "/api/landscape/projects/$id")->json('data.project.report_sent_at'))->not->toBeNull();
});

it('does not stop the completion when WhatsApp fails', function () {
    $this->mock(WhatsAppService::class, fn ($m) => $m->shouldReceive('sendMessage')->andReturn(['success' => false, 'message' => 'down', 'provider' => 'stub']));
    $id = lsProject($this);
    $est = lsCall($this, 'post', "/api/landscape/projects/$id/estimates", ['area_sqft' => 10, 'rate_per_sqft' => 100, 'items' => []])->json('data.estimates.0');
    lsCall($this, 'post', "/api/landscape/estimates/{$est['id']}/approve")->assertOk();
    lsCall($this, 'post', "/api/landscape/projects/$id/sign")->assertOk();
    lsCall($this, 'post', "/api/landscape/projects/$id/start")->assertOk();
    lsCall($this, 'post', "/api/landscape/projects/$id/complete")->assertOk();
    expect(lsCall($this, 'get', "/api/landscape/projects/$id")->json('data.project.status'))->toBe('completed');
});
