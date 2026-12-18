<?php

/** Physical stock counts: draft → submit → verify, or approve / reject, and the quick fix while billing. */

use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->createCompanyWithUser([]);
    $this->user->forceFill(['is_super_admin' => true])->save();
    $this->loc = $this->createLocation();
    $this->product = $this->createProduct(['name' => 'Money Plant', 'current_stock' => 30, 'opening_stock' => 30]);
    $this->h = $this->apiHeaders();
});

function newCount(object $t, float $counted): string
{
    return $t->postJson('/api/stock-verifications', [
        'count_date' => now()->toDateString(), 'location_id' => $t->loc->id,
        'items' => [['product_id' => $t->product->id, 'counted_qty' => $counted]],
    ], $t->h)->assertCreated()->json('data.id');
}

it('lists a count and opens its form data', function () {
    $id = newCount($this, 25);
    $this->getJson('/api/stock-verifications/form-data', $this->h)->assertOk();
    $this->getJson('/api/stock-verifications', $this->h)->assertOk();
    $this->getJson("/api/stock-verifications/{$id}", $this->h)->assertOk();
});

it('refuses to approve or reject a count that is still a draft', function () {
    $id = newCount($this, 25);
    $this->postJson("/api/stock-verifications/{$id}/approve", [], $this->h)->assertStatus(422);
    $this->postJson("/api/stock-verifications/{$id}/reject", ['reason' => 'x'], $this->h)->assertStatus(422);
});

it('approves a waiting count and sets the stock to the counted figure', function () {
    // New counts apply on submit; approve / reject are for older counts still waiting in "submitted".
    $id = newCount($this, 25);
    \App\Models\StockVerification::whereKey($id)->update(['status' => 'submitted', 'submitted_at' => now()]);
    $this->postJson("/api/stock-verifications/{$id}/approve", [], $this->h)->assertOk();
    expect((float) $this->product->fresh()->current_stock)->toBe(25.0);
    // the same count cannot be approved twice
    $this->postJson("/api/stock-verifications/{$id}/approve", [], $this->h)->assertStatus(422);
});

it('rejects a waiting count with a reason and leaves the stock alone', function () {
    $id = newCount($this, 5);
    \App\Models\StockVerification::whereKey($id)->update(['status' => 'submitted', 'submitted_at' => now()]);
    $this->postJson("/api/stock-verifications/{$id}/reject", [], $this->h)->assertStatus(422);   // a reason is needed
    $this->postJson("/api/stock-verifications/{$id}/reject", ['reason' => 'Counted the wrong shelf'], $this->h)->assertOk();
    expect((float) $this->product->fresh()->current_stock)->toBe(30.0);
});

it('updates stock on submit and lets head office verify it afterwards', function () {
    $id = newCount($this, 28);
    $this->postJson("/api/stock-verifications/{$id}/submit", [], $this->h)->assertOk();
    expect((float) $this->product->fresh()->current_stock)->toBe(28.0);
    $this->postJson("/api/stock-verifications/{$id}/verify", ['note' => 'Checked on site'], $this->h)->assertOk();
});

it('fixes the stock at once with a quick count while billing', function () {
    $this->postJson('/api/stock-verifications/quick', ['product_id' => $this->product->id, 'counted_qty' => 12, 'location_id' => $this->loc->id, 'notes' => 'On the shelf'], $this->h)->assertSuccessful();
    expect((float) $this->product->fresh()->current_stock)->toBe(12.0);
    $this->postJson('/api/stock-verifications/quick', ['product_id' => $this->product->id, 'counted_qty' => -1], $this->h)->assertStatus(422);
});

it('refuses a count dated in the future or with no items', function () {
    $this->postJson('/api/stock-verifications', ['count_date' => now()->addDays(3)->toDateString(), 'items' => [['product_id' => $this->product->id, 'counted_qty' => 1]]], $this->h)->assertStatus(422);
    $this->postJson('/api/stock-verifications', ['count_date' => now()->toDateString(), 'items' => []], $this->h)->assertStatus(422);
});
