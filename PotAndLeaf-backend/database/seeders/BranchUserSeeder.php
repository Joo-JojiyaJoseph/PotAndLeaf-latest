<?php

namespace Database\Seeders;

use App\Models\Company;
use App\Models\Location;
use App\Models\Role;
use App\Models\User;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

/**
 * Seeds branch logins per company with global roles assigned on role_user.company_id.
 */
class BranchUserSeeder extends Seeder
{
    public function run(): void
    {
        $people = [
            // 'works' = which location the person is based at: shop = the branch, godown = the store room.
            // Branch / godown logins see and record only that place's data; the Administrator (admin@) is not tied.
            ['name' => 'Branch Manager', 'role' => 'Manager',      'prefix' => 'manager', 'works' => 'shop'],
            ['name' => 'Shop Cashier',   'role' => 'Cashier',      'prefix' => 'cashier', 'works' => 'shop'],
            ['name' => 'Godown Staff',   'role' => 'Godown Staff', 'prefix' => 'godown',  'works' => 'godown'],
        ];

        Company::all()->each(function (Company $company) use ($people) {
            $slug = Str::lower($company->code);
            foreach ($people as $p) {
                $user = User::firstOrCreate(
                    ['email' => "{$p['prefix']}.{$slug}@potandleaf.test"],
                    ['name' => "{$p['name']} ({$company->code})", 'password' => Hash::make('password'), 'is_active' => true],
                );
                $place = Location::where('company_id', $company->id)->where('is_active', true)
                    ->where('type', $p['works'])->orderBy('is_default')->orderBy('name')->first()
                    ?? Location::where('company_id', $company->id)->orderByDesc('is_default')->first();
                $user->companies()->syncWithoutDetaching([$company->id => ['is_default' => true, 'location_id' => $place?->id]]);
                // syncWithoutDetaching leaves an existing row's location alone, so set it explicitly.
                DB::table('company_user')->where('user_id', $user->id)->where('company_id', $company->id)->update(['location_id' => $place?->id]);

                $role = Role::where('slug', Str::slug($p['role']))->first();
                if ($role) {
                    DB::table('role_user')->updateOrInsert(
                        ['user_id' => $user->id, 'company_id' => $company->id],
                        ['role_id' => $role->id, 'updated_at' => now(), 'created_at' => now()],
                    );
                }
            }
        });
    }
}
