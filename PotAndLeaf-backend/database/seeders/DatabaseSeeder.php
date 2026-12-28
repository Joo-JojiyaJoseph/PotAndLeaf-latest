<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;

/**
 * Clean install: permissions, roles and the admin user only.
 * No companies, locations, branch logins, masters or demo data.
 *
 * To clear ALL existing data and seed again (cannot be undone):
 *
 *   php artisan migrate:fresh --seed
 */
class DatabaseSeeder extends Seeder
{
    public function run(): void
    {
        $this->call([
            PermissionSeeder::class,    // permission catalog (needed for roles)
            UserSeeder::class,          // admin user
            AdminRoleSeeder::class,     // protected Administrator role
            StandardRolesSeeder::class, // Manager, Cashier, Branch Admin, ...
        ]);
    }
}
