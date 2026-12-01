<?php

use Illuminate\Foundation\Testing\RefreshDatabase;

uses(RefreshDatabase::class);

it('seeds branch-tied logins and an untied administrator', function () {
    config(['app.key' => 'base64:'.base64_encode(random_bytes(32))]);
    $this->seed(\Database\Seeders\DatabaseSeeder::class);
    $rows = \DB::table('company_user')->join('users', 'users.id', '=', 'company_user.user_id')
        ->leftJoin('locations', 'locations.id', '=', 'company_user.location_id')
        ->select('users.email', 'locations.type', 'locations.name')->get();
    $by = fn (string $pre) => $rows->filter(fn ($r) => str_starts_with($r->email, $pre));
    expect($by('manager.')->every(fn ($r) => $r->type === 'shop'))->toBeTrue();
    expect($by('cashier.')->every(fn ($r) => $r->type === 'shop'))->toBeTrue();
    expect($by('godown.')->count())->toBeGreaterThan(0);
    expect($by('godown.')->every(fn ($r) => $r->type === 'godown'))->toBeTrue();
    $g = \App\Models\User::where('email', 'like', 'godown.%')->first();
    expect($g->hasPermission('expenses.create', $g->companies()->first()->id))->toBeTrue();
});
