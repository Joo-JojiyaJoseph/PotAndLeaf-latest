<?php

/**
 * Admin screens and small actions that had no test: status switches, roles, uploads,
 * master-data detail, loyalty rules, the website (v1) API, and the lookup lists behind forms.
 */

use App\Models\CompanyApiKey;
use App\Models\CompanySetting;
use App\Models\LoyaltyRule;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->createCompanyWithUser([]);
    $this->user->forceFill(['is_super_admin' => true])->save();
    $this->createLocation();
    $this->h = $this->apiHeaders();
});

it('switches a product, customer, supplier and user active or inactive', function () {
    $p = $this->createProduct();
    $c = $this->createCustomer();
    $s = $this->createSupplier();
    $u = User::factory()->create(['is_active' => true]);
    $u->companies()->attach($this->company->id, ['is_default' => true]);

    foreach ([["products/{$p->id}", $p], ["customers/{$c->id}", $c], ["suppliers/{$s->id}", $s]] as [$url, $m]) {
        $this->patchJson("/api/{$url}/status", ['status' => 'inactive'], $this->h)->assertOk();
        expect((string) ($m->fresh()->status->value ?? $m->fresh()->status))->toBe('inactive');
        $this->patchJson("/api/{$url}/status", ['status' => 'active'], $this->h)->assertOk();
        expect((string) ($m->fresh()->status->value ?? $m->fresh()->status))->toBe('active');
    }
    $this->patchJson("/api/users/{$u->id}/status", ['is_active' => false], $this->h)->assertOk();
    expect($u->fresh()->is_active)->toBeFalse();
    $this->patchJson("/api/users/{$u->id}/status", ['is_active' => true], $this->h)->assertOk();
    expect($u->fresh()->is_active)->toBeTrue();
});

it('lets only head office switch a company on or off', function () {
    $other = \App\Models\Company::create(['name' => 'Second Co', 'code' => 'SEC1', 'is_active' => true]);
    $this->patchJson("/api/companies/{$other->id}/status", ['is_active' => false], $this->h)->assertOk();
    expect($other->fresh()->is_active)->toBeFalse();

    $this->user->forceFill(['is_super_admin' => false])->save();
    app('auth')->forgetGuards();
    $this->patchJson("/api/companies/{$other->id}/status", ['is_active' => true], $this->apiHeaders($this->user->fresh()))->assertStatus(403);
});

it('creates, shows, edits and deletes a role', function () {
    $this->seedPermissions();
    $this->getJson('/api/roles/form-data', $this->h)->assertOk();
    $id = $this->postJson('/api/roles', ['name' => 'Floor Staff', 'permissions' => ['sales.view', 'sales.create']], $this->h)->assertCreated()->json('data.id');
    $this->getJson("/api/roles/{$id}", $this->h)->assertOk()->assertJsonPath('data.name', 'Floor Staff');
    $this->putJson("/api/roles/{$id}", ['name' => 'Floor Staff 2', 'permissions' => ['sales.view']], $this->h)->assertOk();
    expect(Role::find($id)->name)->toBe('Floor Staff 2')->and(Role::find($id)->permissions()->count())->toBe(1);
    $this->deleteJson("/api/roles/{$id}", [], $this->h)->assertOk();
    expect(Role::find($id))->toBeNull();
    // a duplicate name is refused
    $this->postJson('/api/roles', ['name' => 'Dup'], $this->h)->assertCreated();
    $this->postJson('/api/roles', ['name' => 'Dup'], $this->h)->assertStatus(422);
});

it('lists the extra permissions a user was granted', function () {
    $u = User::factory()->create(['is_active' => true]);
    $u->companies()->attach($this->company->id, ['is_default' => true]);
    $this->getJson("/api/users/{$u->id}/extra-permissions", $this->h)->assertStatus(in_array(true, [\App\Support\Rbac\AccessRequestTables::ready()]) ? 200 : 503);
});

it('uploads an image and refuses a non-image', function () {
    Storage::fake('public');
    $r = $this->post('/api/uploads', ['file' => UploadedFile::fake()->image('a.png', 20, 20)], $this->h + ['Accept' => 'application/json'])->assertCreated();
    expect($r->json('data.path'))->toStartWith('uploads/');
    Storage::disk('public')->assertExists($r->json('data.path'));
    $this->post('/api/uploads', ['file' => UploadedFile::fake()->create('a.pdf', 10, 'application/pdf')], $this->h + ['Accept' => 'application/json'])->assertStatus(422);
});

it('shows one master category and its lists', function () {
    $this->getJson('/api/masters/categories', $this->h)->assertOk();
    $id = $this->postJson('/api/masters/categories', ['name' => 'Indoor Plants'], $this->h)->assertCreated()->json('data.id');
    $this->getJson("/api/masters/categories/{$id}", $this->h)->assertOk()->assertJsonPath('data.name', 'Indoor Plants');
});

it('creates and removes a loyalty rule', function () {
    $this->getJson('/api/loyalty/rules/form-data', $this->h)->assertOk();
    $id = $this->postJson('/api/loyalty/rules', ['name' => '1 point per 100', 'rule_type' => 'spend', 'earn_rupees' => 100, 'points' => 1, 'is_active' => true], $this->h)->assertCreated()->json('data.id');
    $this->deleteJson("/api/loyalty/rules/{$id}", [], $this->h)->assertOk();
    expect(LoyaltyRule::find($id))->toBeNull();
});

it('answers the lookup lists that fill the forms', function () {
    foreach (['accounting/form-data', 'supplier-payments/form-data', 'transfers/form-data', 'reports/form-data', 'activity-monitoring/form-data', 'advance-orders/form-data', 'bulk-splits/form-data', 'backorders/form-data', 'damage-entries/form-data', 'production/form-data'] as $url) {
        $res = $this->getJson("/api/{$url}", $this->h);
        expect($res->status())->toBeLessThan(500, $url);
        $res->assertOk();
    }
    $this->getJson('/api/activity-monitoring', $this->h)->assertOk();
    $this->getJson('/api/accounting/bank-book', $this->h)->assertOk();
});

it('serves the website API only with a valid key', function () {
    CompanySetting::query()->updateOrCreate(['company_id' => $this->company->id, 'key' => 'website_integration'], ['value' => '1']);
    $key = $this->postJson('/api/company-api-keys', ['name' => 'Site'], $this->h)->assertCreated();
    $plain = $key->json('data.api_key');
    $kid = $key->json('data.id');
    $k = ['X-Api-Key' => $plain, 'Accept' => 'application/json'];
    $product = $this->createProduct(['name' => 'Jade', 'sku' => 'JADE-1']);

    foreach (['company', 'categories', 'branches', 'stock', 'products'] as $p) {
        $this->getJson("/api/v1/{$p}", $k)->assertOk();
        $this->getJson("/api/v1/{$p}", ['Accept' => 'application/json'])->assertStatus(401);
    }
    $this->getJson("/api/v1/products/{$product->id}", $k)->assertOk();

    // a regenerated key replaces the old one; a revoked one stops working
    $new = $this->postJson("/api/company-api-keys/{$kid}/regenerate", [], $this->h)->assertOk()->json('data.api_key');
    expect($new)->not->toBe($plain);
    $this->getJson('/api/v1/company', $k)->assertStatus(401);
    $this->getJson('/api/v1/company', ['X-Api-Key' => $new, 'Accept' => 'application/json'])->assertOk();
});
