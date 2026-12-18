<?php

/** Report screens and exports, commission set-up and day summaries, and backup downloads. */

use App\Models\CommissionRule;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->createCompanyWithUser([]);
    $this->user->forceFill(['is_super_admin' => true])->save();
    $this->createLocation();
    $this->h = $this->apiHeaders();
});

it('opens every detailed report and refuses an unknown one', function () {
    foreach (\App\Services\DetailedReportService::TYPES as $type) {
        $this->getJson("/api/reports/detailed/{$type}", $this->h)->assertOk();
    }
    $this->getJson('/api/reports/detailed/secrets', $this->h)->assertNotFound();
});

it('downloads each report export without a server error', function () {
    $c = $this->createCustomer();
    $urls = ['reports/dashboard/export', 'reports/margin/export', 'reports/profit/export', 'reports/rental/delivery/export', 'reports/rental/income/export',
        'reports/rental/current/export', "reports/rental/customer/{$c->id}/export", 'reports/accounting/creditor-ledger/export', 'inventory/ledger/export', 'reports/production/by-supervisor'];
    $bad = [];
    foreach ($urls as $u) {
        $res = $this->call('GET', "/api/{$u}", [], [], [], $this->transformHeadersToServerVars($this->h));
        $code = $res->getStatusCode();
        if ($code >= 500 || $code === 404) {
            $bad[] = $u.' => '.$code;
        }
    }
    expect($bad)->toBe([]);
});

it('previews the end-of-day management summary and answers when sending', function () {
    $this->getJson('/api/reports/eod-management/preview', $this->h)->assertOk();
    expect($this->postJson('/api/reports/eod-management/send', [], $this->h)->status())->toBeLessThan(500);
});

it('keeps commission tiers and daily targets on a rule', function () {
    $staff = \App\Models\User::factory()->create(['is_active' => true]);
    $staff->companies()->attach($this->company->id, ['is_default' => true]);
    $this->postJson('/api/commission/rules', ['user_id' => $staff->id, 'rate_type' => 'percent', 'base_percent' => 2], $this->h)->assertOk();
    $rule = CommissionRule::where('user_id', $staff->id)->firstOrFail();

    $this->postJson("/api/commission/rules/{$rule->id}/tiers", ['tiers' => [['min_amount' => 0, 'max_amount' => 10000, 'percent' => 1], ['min_amount' => 10000, 'percent' => 3]]], $this->h)->assertOk();
    expect($rule->tiers()->count())->toBe(2);
    $this->postJson("/api/commission/rules/{$rule->id}/tiers", ['tiers' => [['min_amount' => 0, 'percent' => 2]]], $this->h)->assertOk();
    expect($rule->tiers()->count())->toBe(1);   // the list is replaced, not added to

    $this->postJson("/api/commission/rules/{$rule->id}/daily-targets", ['targets' => [['min_amount' => 5000, 'bonus_amount' => 200]]], $this->h)->assertOk();
    $this->postJson("/api/commission/rules/{$rule->id}/tiers", ['tiers' => [['min_amount' => 0]]], $this->h)->assertStatus(422);   // a percent is needed
});

it('opens the commission day screens and processes the evening summaries', function () {
    foreach (['commission/seasonal-care-sends', 'commission/daily-summary?user_id='.$this->user->id] as $u) {
        $this->getJson("/api/{$u}", $this->h)->assertOk();
    }
    $this->getJson('/api/commission/supervisor-entries?user_id='.$this->user->id, $this->h)->assertOk();
    expect($this->postJson('/api/commission/send-eod', ['date' => now()->toDateString()], $this->h)->status())->toBeLessThan(500);
});

it('downloads a saved backup and refuses a path that climbs out of the backups folder', function () {
    Storage::fake('local');
    Storage::disk('local')->put('backups/backup_20261026_141704_manual.sqlite', 'data');
    $this->get('/api/backups/backup_20261026_141704_manual.sqlite/download', $this->h)->assertOk();
    expect($this->get('/api/backups/..%2F.env/download', $this->h)->status())->toBeIn([404, 422, 403]);
    expect($this->get('/api/backups/missing.sqlite/download', $this->h)->status())->toBeIn([404, 422]);
});
