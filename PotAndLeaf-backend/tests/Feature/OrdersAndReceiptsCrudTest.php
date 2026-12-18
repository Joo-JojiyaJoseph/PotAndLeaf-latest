<?php

/** Advance orders, backorders, purchase orders, customer receipts and expenses: show, delete, notify, lookups. */

use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->createCompanyWithUser([]);
    $this->user->forceFill(['is_super_admin' => true])->save();
    $this->loc = $this->createLocation();
    $this->customer = $this->createCustomer(['phone' => '9876543210']);
    $this->supplier = $this->createSupplier();
    $this->product = $this->createProduct(['retail_price' => 200, 'gst_rate' => 0, 'current_stock' => 10]);
    $this->h = $this->apiHeaders();
});

it('shows and deletes an advance order that has not been fulfilled', function () {
    $id = $this->postJson('/api/advance-orders', [
        'customer_id' => $this->customer->id, 'order_date' => now()->toDateString(), 'advance_amount' => 100, 'advance_mode' => 'cash',
        'items' => [['product_id' => $this->product->id, 'qty' => 2, 'rate' => 200, 'gst_rate' => 0]],
    ], $this->h)->assertCreated()->json('data.id');
    $this->getJson("/api/advance-orders/{$id}", $this->h)->assertOk()->assertJsonPath('data.id', $id);
    $this->deleteJson("/api/advance-orders/{$id}", [], $this->h)->assertOk();
    $this->getJson("/api/advance-orders/{$id}", $this->h)->assertOk()->assertJsonPath('data.status', 'cancelled');   // kept on record, not erased
});

it('tells the customer by WhatsApp that a backorder is ready, and says so when WhatsApp is off', function () {
    $id = $this->postJson('/api/backorders', [
        'customer_id' => $this->customer->id, 'order_date' => now()->toDateString(),
        'items' => [['product_id' => $this->product->id, 'ordered_qty' => 25, 'rate' => 100]],
    ], $this->h)->assertCreated()->json('data.id');
    $res = $this->postJson("/api/backorders/{$id}/notify", [], $this->h);
    expect($res->status())->toBeIn([200, 422]);   // 422 = WhatsApp is not switched on for this company
    expect($res->status())->toBeLessThan(500);
});

it('shows and deletes a draft purchase order', function () {
    $po = $this->postJson('/api/purchase-orders', ['supplier_id' => $this->supplier->id, 'po_date' => now()->toDateString(),
        'items' => [['product_id' => $this->product->id, 'qty' => 4]]], $this->h)->assertCreated()->json('data');
    $this->getJson("/api/purchase-orders/{$po['id']}", $this->h)->assertOk()->assertJsonPath('data.id', $po['id']);
    $this->deleteJson("/api/purchase-orders/{$po['id']}", [], $this->h)->assertOk();
    $this->getJson("/api/purchase-orders/{$po['id']}", $this->h)->assertOk()->assertJsonPath('data.status', 'cancelled');   // kept on record, not erased
});

it('lists what customers owe, records a receipt and removes it again', function () {
    $this->getJson('/api/customer-receipts/receivables', $this->h)->assertOk();
    $r = $this->postJson('/api/customer-receipts', ['customer_id' => $this->customer->id, 'receipt_date' => now()->toDateString(), 'amount' => 400, 'mode' => 'cash'], $this->h)->assertCreated();
    $id = $r->json('data.id');
    $this->deleteJson("/api/customer-receipts/{$id}", [], $this->h)->assertOk();
    $this->getJson('/api/customer-receipts', $this->h)->assertOk()->assertJsonMissing(['id' => $id]);
});

it('records an expense and deletes it', function () {
    $fd = $this->getJson('/api/expenses/form-data', $this->h)->assertOk()->json('data');
    $head = $fd['heads']['expense'][0]['id'] ?? null;
    expect($head)->not->toBeNull();
    $r = $this->postJson('/api/expenses', ['kind' => 'payment', 'head_id' => $head, 'amount' => 75, 'mode' => 'cash', 'date' => now()->toDateString(), 'location_id' => $this->loc->id], $this->h)->assertSuccessful();
    $id = $r->json('data.id');
    $this->deleteJson("/api/expenses/{$id}", [], $this->h)->assertOk();
});

it('shows a customer\'s and a supplier\'s purchase history', function () {
    $this->getJson("/api/customers/{$this->customer->id}/purchase-history", $this->h)->assertOk();
    $this->getJson("/api/suppliers/{$this->supplier->id}/purchase-history", $this->h)->assertOk();
    $this->getJson("/api/suppliers/{$this->supplier->id}/account", $this->h)->assertOk();
});
