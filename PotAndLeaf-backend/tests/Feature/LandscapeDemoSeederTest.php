<?php

use App\Models\Company;
use App\Models\Location;
use App\Models\User;
use Database\Seeders\LandscapeDemoSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->seedPermissions();
    $this->co = Company::create(['name' => 'Cheerakuzhy', 'code' => 'CK'.\Illuminate\Support\Str::upper(\Illuminate\Support\Str::random(3)), 'is_active' => true]);
    $this->su = User::factory()->create(['email' => 'su@t.test', 'is_super_admin' => true, 'is_active' => true]);
    $this->h = fn () => ['Authorization' => 'Bearer '.$this->su->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $this->co->id, 'Accept' => 'application/json'];
});

it('seeds one project in every stage and the screens can read them', function () {
    $this->seed(LandscapeDemoSeeder::class);
    $this->seed(LandscapeDemoSeeder::class);   // running twice adds nothing

    expect(\App\Models\LandscapeProject::where('company_id', $this->co->id)->count())->toBe(6);
    expect(Location::where('company_id', $this->co->id)->where('is_landscape', true)->exists())->toBeTrue();

    $list = $this->getJson('/api/landscape/projects', ($this->h)())->assertOk()->json('data');
    expect($list['rows'] ?? $list)->not->toBeEmpty();

    $done = \App\Models\LandscapeProject::where('project_no', 'LSP-DEMO-005')->first();
    $d = $this->getJson("/api/landscape/projects/{$done->id}", ($this->h)())->assertOk()->json('data');
    expect($d['project']['status'])->toBe('completed');
    expect($d['changes'])->toHaveCount(2);
    expect($d['changes'][1]['new_number'])->toEqual(50);          // older change first when sorted newest-first
    expect($d['report']['contract_value'])->toBeGreaterThan(0);
});

it('keeps the numbers of a recorded change so the next change starts from them', function () {
    $this->seed(LandscapeDemoSeeder::class);
    $p = \App\Models\LandscapeProject::where('project_no', 'LSP-DEMO-004')->first();
    $r = $this->postJson("/api/landscape/projects/{$p->id}/changes", [
        'kind' => 'other', 'item_name' => 'Rate per sq ft', 'old_value' => '₹85.00', 'new_value' => '₹90.00', 'old_number' => 85, 'new_number' => 90, 'price_effect' => 30680,
    ], ($this->h)())->assertSuccessful()->json('data');
    $row = collect($r['changes'])->firstWhere('item_name', 'Rate per sq ft');
    expect($row['new_number'])->toEqual(90)->and($row['price_effect'])->toEqual(30680);
});

it('records a brand-new plant added during the work with its rate, and a plain field with no old value', function () {
    $this->seed(LandscapeDemoSeeder::class);
    $p = \App\Models\LandscapeProject::where('project_no', 'LSP-DEMO-004')->first();
    $r = $this->postJson("/api/landscape/projects/{$p->id}/changes", [
        'kind' => 'plant', 'item_name' => 'Rose Red', 'old_qty' => 0, 'new_qty' => 12, 'rate' => 80, 'old_value' => '0 nos', 'new_value' => '12 nos',
        'extra' => [['label' => 'Rate each', 'value' => '80']], 'price_effect' => 1132.8,
    ], ($this->h)())->assertSuccessful()->json('data');
    $row = collect($r['changes'])->firstWhere('item_name', 'Rose Red');
    expect($row['new_number'])->toEqual(12)->and($row['extra'][0]['value'])->toBe('80')->and($row['price_effect'])->toEqual(1132.8);
    $r2 = $this->postJson("/api/landscape/projects/{$p->id}/changes", ['kind' => 'other', 'item_name' => 'Soil / filling', 'price_effect' => 0], ($this->h)())->assertSuccessful()->json('data');
    expect(collect($r2['changes'])->firstWhere('item_name', 'Soil / filling')['old_value'])->toBeNull();
});

it('takes an advance from the customer even before the quotation is approved, but not on a cancelled job', function () {
    $this->seed(LandscapeDemoSeeder::class);
    $quoted = \App\Models\LandscapeProject::where('project_no', 'LSP-DEMO-002')->first();
    $this->postJson("/api/landscape/projects/{$quoted->id}/payments", ['amount' => 1000, 'mode' => 'cash', 'note' => 'Advance'], ($this->h)())->assertStatus(201);
    $quoted->update(['status' => 'cancelled']);
    $this->postJson("/api/landscape/projects/{$quoted->id}/payments", ['amount' => 1000, 'mode' => 'cash'], ($this->h)())->assertStatus(422);
    $approved = \App\Models\LandscapeProject::where('project_no', 'LSP-DEMO-003')->first();
    $this->postJson("/api/landscape/projects/{$approved->id}/payments", ['amount' => 1000, 'mode' => 'cash', 'note' => 'Advance'], ($this->h)())->assertStatus(201);
});
