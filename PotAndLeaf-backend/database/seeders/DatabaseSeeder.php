<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;

class DatabaseSeeder extends Seeder
{
    public function run(): void
    {
        $this->call([
            PermissionSeeder::class,    // permission catalog (needed for roles)
            CompanySeeder::class,
            UserSeeder::class,
            AdminRoleSeeder::class,
            StandardRolesSeeder::class, 
            LookupSeeder::class,
            LocationSeeder::class,   // before BranchUserSeeder: branch logins are tied to a location
            BranchUserSeeder::class,
            SupplierSeeder::class,
            ProductSeeder::class,
            CustomerSeeder::class,
            // DemoSeeder::class,
            // SupplementalDataSeeder::class,
            // TestDataSeeder::class,   // everything below + demo data; run with:  php artisan db:seed --class=TestDataSeeder
        ]);
    }
}
