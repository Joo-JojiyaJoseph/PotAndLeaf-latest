<?php
use App\Models\Company; use App\Models\User; use Database\Seeders\LandscapeDemoSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase; use Tests\Support\CreatesErpFixtures;
uses(RefreshDatabase::class, CreatesErpFixtures::class);
it('lets head office open and save a day on another company project', function () {
    $this->seedPermissions();
    $co = Company::create(['name' => 'C', 'code' => 'CKX', 'is_active' => true]);
    $other = Company::create(['name' => 'D', 'code' => 'DKX', 'is_active' => true]);
    $su = User::factory()->create(['is_super_admin' => true, 'is_active' => true]);
    $this->seed(LandscapeDemoSeeder::class);
    $p = \App\Models\LandscapeProject::where('project_no', 'LSP-DEMO-004')->first();
    $h = ['Authorization' => 'Bearer '.$su->createToken('t')->plainTextToken, 'X-Company-Id' => (string) $other->id, 'Accept' => 'application/json'];
    $this->getJson("/api/landscape/projects/{$p->id}/day?date=".now()->toDateString(), $h)->assertOk();
    $this->putJson("/api/landscape/projects/{$p->id}/day", ['date' => now()->toDateString(), 'workers' => [['name' => 'Ravi', 'wage' => 600]]], $h)->assertOk();
});
