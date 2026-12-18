<?php

/** Plant rental, end to end through the API: create → activate → invoice → pay → return → settle. */

use App\Models\Rental;
use App\Models\RentalInvoice;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

beforeEach(function () {
    $this->createCompanyWithUser(['rental.view', 'rental.create', 'rental.bill', 'rental.return', 'rental.delete', 'rental.manage']);
    $this->user->forceFill(['is_super_admin' => true])->save();
    $this->loc = $this->createLocation();
    $this->customer = $this->createCustomer(['phone' => '9876543210']);
    $this->palm = $this->createProduct(['name' => 'Areca Palm', 'is_rental' => true, 'rental_daily_rate' => 10, 'current_stock' => 20]);
    $this->h = $this->apiHeaders();
});

function newRentalId(object $t): string
{
    return $t->postJson('/api/rentals', [
        'customer_id' => $t->customer->id, 'location_id' => $t->loc->id, 'start_date' => now()->subDays(10)->toDateString(),
        'expected_end_date' => now()->addDays(20)->toDateString(), 'billing_cycle' => 'monthly', 'deposit' => 500,
        'items' => [['product_id' => $t->palm->id, 'qty' => 4, 'rate_per_cycle' => 100]],
    ], $t->h)->assertCreated()->json('data.id');
}

it('runs a rental from booking to settlement', function () {
    $this->getJson('/api/rentals/form-data', $this->h)->assertOk();
    $id = newRentalId($this);
    $this->getJson("/api/rentals/{$id}", $this->h)->assertOk()->assertJsonPath('data.status', 'draft');

    // going out: stock leaves and the rental is active
    $this->postJson("/api/rentals/{$id}/activate", [], $this->h)->assertOk();
    expect(Rental::find($id)->status)->toBe('active');
    expect((float) $this->palm->fresh()->current_stock)->toBe(16.0);

    // a bill for one period; paying it twice is refused
    $inv = $this->postJson("/api/rentals/{$id}/invoices", ['period_from' => now()->subDays(10)->toDateString(), 'period_to' => now()->toDateString()], $this->h)->assertOk();
    $invId = RentalInvoice::where('rental_id', $id)->value('id');
    expect(RentalInvoice::find($invId))->not->toBeNull();
    $this->postJson("/api/rental-invoices/{$invId}/paid", [], $this->h)->assertOk();
    expect(RentalInvoice::find($invId)->status)->toBe('paid');
    // paying again changes nothing: the customer's balance is reduced only once
    $owed = (float) $this->customer->fresh()->outstanding;
    $this->postJson("/api/rental-invoices/{$invId}/paid", [], $this->h)->assertOk();
    expect((float) $this->customer->fresh()->outstanding)->toBe($owed);

    // two come back, then the rest, then settle
    $lineId = Rental::find($id)->items()->value('id');
    $this->postJson("/api/rentals/{$id}/return", ['returns' => [['id' => $lineId, 'qty' => 2]]], $this->h)->assertOk();
    expect((float) $this->palm->fresh()->current_stock)->toBe(18.0);
    $this->postJson("/api/rentals/{$id}/return", ['returns' => [['id' => $lineId, 'qty' => 2]]], $this->h)->assertOk();
    // everything is back, so the rental is marked returned and cannot be settled again
    expect(Rental::find($id)->status)->toBe('returned');
    expect((float) $this->palm->fresh()->current_stock)->toBe(20.0);
    $this->postJson("/api/rentals/{$id}/settle", [], $this->h)->assertStatus(422);
});

it('settles an active rental in one step', function () {
    $id = newRentalId($this);
    $this->postJson("/api/rentals/{$id}/activate", [], $this->h)->assertOk();
    $line = Rental::find($id)->items()->first();
    $this->postJson("/api/rentals/{$id}/settle", ['return_date' => now()->toDateString(), 'damage_charge' => 0,
        'lines' => [['id' => $line->id, 'returned' => 3, 'damaged' => 1, 'missing' => 0]]], $this->h)->assertOk();
    expect(Rental::find($id)->status)->toBe('returned');
});

it('never records more returned than went out', function () {
    $id = newRentalId($this);
    $this->postJson("/api/rentals/{$id}/activate", [], $this->h)->assertOk();
    $line = Rental::find($id)->items()->first();
    $this->postJson("/api/rentals/{$id}/return", ['returns' => [['id' => $line->id, 'qty' => 9]]], $this->h);
    $line->refresh();
    expect((float) $line->returned_qty)->toBeLessThanOrEqual((float) $line->qty);
    expect((float) $this->palm->fresh()->current_stock)->toBeLessThanOrEqual(20.0);
});

it('refuses a discount bigger than the rent bill', function () {
    $id = newRentalId($this);
    $this->postJson("/api/rentals/{$id}/activate", [], $this->h)->assertOk();
    $this->postJson("/api/rentals/{$id}/invoices", ['period_from' => now()->subDays(10)->toDateString(), 'period_to' => now()->toDateString()], $this->h)->assertOk();
    $invId = RentalInvoice::where('rental_id', $id)->value('id');
    $this->postJson("/api/rental-invoices/{$invId}/paid", ['discount_amount' => 999999], $this->h)->assertStatus(422);
    expect(RentalInvoice::find($invId)->status)->not->toBe('paid');
});

it('refuses to rent a product that is not marked rentable', function () {
    $plain = $this->createProduct(['name' => 'Clay Pot', 'is_rental' => false]);
    $this->postJson('/api/rentals', [
        'customer_id' => $this->customer->id, 'start_date' => now()->toDateString(), 'billing_cycle' => 'weekly',
        'items' => [['product_id' => $plain->id, 'qty' => 1, 'rate_per_cycle' => 10]],
    ], $this->h)->assertStatus(422);
});

it('cancels a rental that has not gone out', function () {
    $id = newRentalId($this);
    $this->deleteJson("/api/rentals/{$id}", [], $this->h)->assertOk();
    expect(Rental::find($id)->status)->toBe('cancelled');
});

it('prints a rent bill as a PDF and answers when sending it on WhatsApp', function () {
    $id = newRentalId($this);
    $this->postJson("/api/rentals/{$id}/activate", [], $this->h)->assertOk();
    $this->postJson("/api/rentals/{$id}/invoices", ['period_from' => now()->subDays(10)->toDateString(), 'period_to' => now()->toDateString()], $this->h)->assertOk();
    $invId = RentalInvoice::where('rental_id', $id)->value('id');
    $pdf = $this->get("/api/rental-invoices/{$invId}/invoice.pdf", $this->h)->assertOk();
    expect($pdf->headers->get('content-type'))->toContain('pdf');
    expect($this->postJson("/api/rental-invoices/{$invId}/whatsapp", [], $this->h)->status())->toBeLessThan(500);
});
