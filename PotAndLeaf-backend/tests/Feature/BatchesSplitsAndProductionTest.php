<?php

/** Batches (scan, opening batches, per-product lists), draft bulk splits, and BOM edits. */

use App\Models\Bom;
use App\Models\ProductBatch;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->createCompanyWithUser([]);
    $this->user->forceFill(['is_super_admin' => true])->save();
    $this->loc = $this->createLocation();
    $this->product = $this->createProduct(['name' => 'Ficus', 'current_stock' => 30, 'opening_stock' => 30, 'gst_rate' => 0]);
    $this->h = $this->apiHeaders();
});

function makeBatch(object $t, float $qty = 30): ProductBatch
{
    return ProductBatch::create(['company_id' => $t->company->id, 'product_id' => $t->product->id, 'location_id' => $t->loc->id,
        'batch_no' => 'B-'.random_int(100, 999), 'barcode' => 'BC-'.random_int(10000, 99999), 'qty' => $qty, 'remaining_qty' => $qty,
        'cost_price' => 50, 'status' => 'active', 'received_at' => now()]);
}

it('finds a batch by its barcode and refuses an empty or unknown one', function () {
    $b = makeBatch($this);
    $this->getJson('/api/batches/scan?barcode='.$b->barcode, $this->h)->assertOk();
    $this->getJson('/api/batches/scan?barcode=', $this->h)->assertStatus(422);
    expect($this->getJson('/api/batches/scan?barcode=NOPE-000', $this->h)->status())->toBeIn([404, 422]);
});

it('lists the batches of a product', function () {
    makeBatch($this);
    $this->getJson("/api/products/{$this->product->id}/batches", $this->h)->assertOk();
});

it('makes opening batches for stock that has none, and does it only once', function () {
    $first = $this->postJson('/api/batches/generate-opening', [], $this->h)->assertOk();
    expect(ProductBatch::where('product_id', $this->product->id)->sum('remaining_qty'))->toEqual(30);
    $this->postJson('/api/batches/generate-opening', [], $this->h)->assertOk();
    expect(ProductBatch::where('product_id', $this->product->id)->sum('remaining_qty'))->toEqual(30);   // no double count
});

it('keeps a bulk split as a draft until it is confirmed', function () {
    $b = makeBatch($this);
    $id = $this->postJson('/api/bulk-splits', [
        'source_product_id' => $this->product->id, 'source_batch_id' => $b->id, 'source_qty' => 6, 'split_date' => now()->toDateString(),
        'split_mode' => 'manual', 'auto_create_products' => true,
        'items' => [['qty' => 6, 'split_label' => 'Small', 'retail_price' => 100, 'mrp' => 120]],
    ], $this->h)->assertCreated()->json('data.id');
    expect((float) $b->fresh()->remaining_qty)->toBe(30.0);          // nothing moves yet
    $this->getJson("/api/bulk-splits/{$id}", $this->h)->assertOk();
    $this->postJson("/api/bulk-splits/{$id}/confirm", [], $this->h)->assertOk();
    expect((float) $b->fresh()->remaining_qty)->toBe(24.0);          // 6 left the source batch
    $this->postJson("/api/bulk-splits/{$id}/confirm", [], $this->h);   // confirming again must not take stock a second time
    expect((float) $b->fresh()->remaining_qty)->toBe(24.0);
});

it('refuses to split more than the batch holds', function () {
    $b = makeBatch($this, 5);
    $this->postJson('/api/bulk-splits', [
        'source_product_id' => $this->product->id, 'source_batch_id' => $b->id, 'source_qty' => 9, 'split_date' => now()->toDateString(),
        'split_mode' => 'manual', 'auto_create_products' => true,
        'items' => [['qty' => 9, 'split_label' => 'Small', 'retail_price' => 100, 'mrp' => 120]],
    ], $this->h)->assertStatus(422);
});

it('edits and removes a bill of materials', function () {
    $out = $this->createProduct(['name' => 'Potted Ficus', 'current_stock' => 0, 'opening_stock' => 0, 'gst_rate' => 0]);
    $bom = Bom::create(['company_id' => $this->company->id, 'product_id' => $out->id, 'output_product_id' => $out->id, 'name' => 'Pot it', 'output_qty' => 1, 'is_active' => true]);
    $bom->items()->create(['component_product_id' => $this->product->id, 'qty' => 2, 'wastage_pct' => 0]);

    $this->putJson("/api/production/boms/{$bom->id}", [
        'name' => 'Pot it v2', 'product_id' => $out->id, 'output_product_id' => $out->id, 'output_qty' => 1,
        'items' => [['component_product_id' => $this->product->id, 'qty' => 3, 'wastage_pct' => 0]],
    ], $this->h)->assertOk();
    expect($bom->fresh()->name)->toBe('Pot it v2');
    $this->deleteJson("/api/production/boms/{$bom->id}", [], $this->h)->assertOk();
    expect(Bom::find($bom->id))->toBeNull();
});
