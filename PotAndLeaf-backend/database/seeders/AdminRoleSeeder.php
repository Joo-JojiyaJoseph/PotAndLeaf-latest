<?php

namespace Database\Seeders;

use App\Actions\Rbac\EnsureCompanyAdminRole;
use App\Models\Company;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Database\Seeder;

/**
 * Runs after PermissionSeeder so the "*" permission exists. Creates the
 * protected Administrator role and, for any company that already exists,
 * assigns it to the admin user.
 */
class AdminRoleSeeder extends Seeder
{
    public function run(): void
    {
        // Created here too, because a clean install has no company yet.
        $role = Role::firstOrCreate(
            ['slug' => 'administrator'],
            ['name' => 'Company Admin', 'description' => 'Full access to this company and all its branches.', 'is_system' => true],
        );

        $wildcard = Permission::where('name', '*')->first();
        if ($wildcard) {
            $role->permissions()->syncWithoutDetaching([$wildcard->id]);
        }

        $admin = User::where('email', 'admin@potandleaf.test')->first();
        $action = app(EnsureCompanyAdminRole::class);

        Company::all()->each(fn (Company $company) => $action->handle($company, $admin));
    }
}
