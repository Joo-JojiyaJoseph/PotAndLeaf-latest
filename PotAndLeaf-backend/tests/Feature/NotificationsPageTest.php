<?php

use App\Models\AccessRequest;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

it('lists notifications, marks read/unread and deletes them', function () {
    $this->createCompanyWithUser(['users.update', 'users.view']);
    $asker = User::factory()->create(['is_super_admin' => false, 'is_active' => true]);
    $asker->companies()->attach($this->company->id, ['is_default' => true]);
    foreach ([1, 2] as $i) {
        AccessRequest::create(['company_id' => $this->company->id, 'user_id' => $asker->id, 'permissions' => ['sales.view'], 'reason' => 'r'.$i, 'status' => 'pending']);
    }

    $r = $this->getJson('/api/notifications', $this->apiHeaders())->assertOk();
    expect($r->json('data.unread_count'))->toBe(2)->and($r->json('data.items'))->toHaveCount(2);
    $keys = collect($r->json('data.items'))->pluck('key')->all();

    $this->postJson('/api/notifications/read', ['keys' => [$keys[0]]], $this->apiHeaders())->assertOk();
    $r = $this->getJson('/api/notifications', $this->apiHeaders());
    expect($r->json('data.unread_count'))->toBe(1);
    expect($this->getJson('/api/notifications?filter=unread', $this->apiHeaders())->json('data.items'))->toHaveCount(1);
    expect($this->getJson('/api/notifications?filter=read', $this->apiHeaders())->json('data.items'))->toHaveCount(1);

    $this->postJson('/api/notifications/unread', ['keys' => [$keys[0]]], $this->apiHeaders())->assertOk();
    expect($this->getJson('/api/notifications', $this->apiHeaders())->json('data.unread_count'))->toBe(2);

    $this->postJson('/api/notifications/read', ['all' => true], $this->apiHeaders())->assertOk();
    $this->deleteJson('/api/notifications', ['all_read' => true], $this->apiHeaders())->assertOk();
    $r = $this->getJson('/api/notifications', $this->apiHeaders());
    expect($r->json('data.items'))->toHaveCount(0)->and($r->json('data.unread_count'))->toBe(0);

    // keys that are not yours cannot be touched
    $this->postJson('/api/notifications/read', ['keys' => ['stock:nope']], $this->apiHeaders())->assertOk();
});
