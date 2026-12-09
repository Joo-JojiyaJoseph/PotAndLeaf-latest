<?php

use App\Models\Company;
use App\Models\Customer;
use App\Models\Location;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

it('lets the super admin see, open and estimate landscaping projects of every company', function () {
    $this->seedPermissions();
    $mkCo = function (string $name) {
        $co = Company::create(['name' => $name, 'code' => 'L'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
        $div = Location::create(['company_id' => $co->id, 'name' => $name.' Landscape', 'code' => 'LS', 'type' => 'shop', 'is_default' => false, 'is_active' => true, 'is_landscape' => true]);
        return [$co, $div];
    };
    [$c1, $d1] = $mkCo('Alpha');
    [$c2, $d2] = $mkCo('Beta');
    $su = User::factory()->create(['email' => 'su@t.test', 'is_super_admin' => true, 'is_active' => true]);
    $h = fn (Company $c, array $extra = []) => ['Authorization' => 'Bearer '.$su->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $c->id, 'Accept' => 'application/json'];
    $body = fn ($d, $t) => ['title' => $t, 'location_id' => $d->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry', 'quoted_amount' => 0, 'advance_received' => 0];
    $this->postJson('/api/landscape/projects', $body($d1, 'Alpha job'), $h($c1))->assertCreated();
    app('auth')->forgetGuards();
    $r2 = $this->postJson('/api/landscape/projects', $body($d2, 'Beta job'), $h($c2))->assertCreated();
    app('auth')->forgetGuards();

    $all = $this->getJson('/api/landscape/projects?company_id=all', $h($c1))->assertOk();
    expect(collect($all->json('data'))->pluck('title')->sort()->values()->all())->toBe(['Alpha job', 'Beta job']);
    expect(collect($all->json('data'))->pluck('company')->filter()->count())->toBe(2);
    app('auth')->forgetGuards();

    // Open Beta's project while the header company is Alpha, and add an estimate to it.
    $this->getJson('/api/landscape/projects/'.$r2->json('data.id'), $h($c1))->assertOk();
    app('auth')->forgetGuards();
    $e = $this->postJson('/api/landscape/projects/'.$r2->json('data.id').'/estimates', ['area_sqft' => 100, 'rate_per_sqft' => 50, 'items' => []], $h($c1));
    fwrite(STDERR, "\n[estimate] ".$e->status().' '.substr($e->getContent(), 0, 160)."\n");
    expect($e->status())->toBeIn([200, 201]);
});

it('HO gets the landscape branches of every company and can create a project and a daily sheet', function () {
    $this->seedPermissions();
    $plain = Company::create(['name' => 'Plain', 'code' => 'PLN', 'is_active' => true]);
    Location::create(['company_id' => $plain->id, 'name' => 'Plain Main', 'code' => 'PM', 'type' => 'shop', 'is_default' => true, 'is_active' => true]);
    $land = Company::create(['name' => 'Green', 'code' => 'GRN', 'is_active' => true]);
    $div = Location::create(['company_id' => $land->id, 'name' => 'Green Landscape', 'code' => 'GL', 'type' => 'shop', 'is_default' => false, 'is_active' => true, 'is_landscape' => true]);
    $su = User::factory()->create(['email' => 'ho2@t.test', 'is_super_admin' => true, 'is_active' => true]);
    $h = ['Authorization' => 'Bearer '.$su->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $plain->id, 'Accept' => 'application/json'];

    $fd = $this->getJson('/api/landscape/form-data?company_id=all', $h)->assertOk()->json('data');
    expect(collect($fd['divisions'])->pluck('name')->all())->toBe(['Green Landscape'])->and($fd['divisions'][0]['company'])->toBe('Green');

    app('auth')->forgetGuards();
    $p = $this->postJson('/api/landscape/projects', ['title' => 'J', 'location_id' => $div->id, 'service_type' => 'outdoor_landscaping', 'status' => 'enquiry', 'quoted_amount' => 0, 'advance_received' => 0], $h)->assertCreated();
    expect(\App\Models\LandscapeProject::find($p->json('data.id'))->company_id)->toBe($land->id);

    app('auth')->forgetGuards();
    $this->putJson('/api/landscape/statements', ['date' => now()->toDateString(), 'location_id' => $div->id, 'opening_balance' => 100, 'sites' => []], $h)->assertOk();
    app('auth')->forgetGuards();
    $s = $this->getJson('/api/landscape/statements?date='.now()->toDateString().'&location_id='.$div->id, $h)->assertOk();
    expect($s->json('data.statement.opening_balance'))->toEqual(100);
});
