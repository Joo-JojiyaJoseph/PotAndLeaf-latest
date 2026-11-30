<?php

namespace Database\Seeders;

use App\Actions\Purchases\ConfirmPurchase;
use App\Actions\Purchases\CreatePurchase;
use App\Actions\Sales\ConfirmSale;
use App\Actions\Sales\CreateSale;
use App\Models\Company;
use App\Models\Customer;
use App\Models\LandscapeCommission;
use App\Models\LandscapeDailyStatement;
use App\Models\LandscapeEstimate;
use App\Models\LandscapeProject;
use App\Models\LandscapeWorkEntry;
use App\Models\LedgerAccount;
use App\Models\Location;
use App\Models\Product;
use App\Models\Sale;
use App\Models\ProductBatch;
use App\Models\ProductBrand;
use App\Models\ProductCategory;
use App\Models\ProductUnit;
use App\Models\Supplier;
use App\Models\User;
use App\Services\AccountingEngine;
use App\Services\BulkSplitService;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\Auth;

/**
 * Test data for every module, on top of the normal masters.
 *
 *   php artisan migrate:fresh --seed          (masters: company, users, roles, catalog, customers…)
 *   php artisan db:seed --class=TestDataSeeder
 *
 * It reuses the app's own services/actions (purchases, sales, splits, payments…) so stock, ledgers and
 * accounting vouchers are posted exactly as in real use. Every block is independent and idempotent:
 * run it again and it skips what already exists; a block that fails prints a warning and the rest continue.
 * Only for testing — never run it on live data.
 */
class TestDataSeeder extends Seeder
{
    private ?int $userId = null;

    public function run(): void
    {
        $admin = User::where('is_super_admin', true)->first() ?? User::first();
        if ($admin) {
            Auth::login($admin);
            $this->userId = $admin->id;
        }

        // Masters first, in case only part of the DatabaseSeeder was run.
        foreach ([PermissionSeeder::class, CompanySeeder::class, LookupSeeder::class, LocationSeeder::class, SupplierSeeder::class, ProductSeeder::class, CustomerSeeder::class] as $class) {
            $this->step(class_basename($class), fn () => $this->call($class));
        }

        // Existing demo blocks: purchases, sales, payments, receipts, production, rental, PO, advance order,
        // then returns, transfers, stock counts, damage, commission, loyalty, WhatsApp logs and so on.
        $this->step('DemoSeeder', fn () => $this->call(DemoSeeder::class));
        $this->step('SupplementalDataSeeder', fn () => $this->call(SupplementalDataSeeder::class));

        Company::orderBy('id')->each(function (Company $company) {
            $this->step("Category care guides [{$company->name}]", fn () => $this->careGuides($company));
            $this->step("Stock + sales volume [{$company->name}]", fn () => $this->volume($company));
            $this->step("Pack split (bag → kg packets) [{$company->name}]", fn () => $this->packSplit($company));
            $this->step("Expenses [{$company->name}]", fn () => $this->expenses($company));
            $this->step("Landscape [{$company->name}]", fn () => $this->landscape($company));
        });

        Auth::logout();
    }

    private function step(string $label, callable $fn): void
    {
        try {
            $fn();
            $this->command?->info("✔ {$label}");
        } catch (\Throwable $e) {
            $this->command?->warn("✖ {$label}: ".$e->getMessage());
        }
    }

    /** Care guides on a few categories so the post-sale WhatsApp "care guide" has text to send. */
    private function careGuides(Company $company): void
    {
        $guides = [
            'PLANT' => ['Water twice a week, keep in bright indirect light, feed monthly with vermicompost.', 'ആഴ്ചയിൽ രണ്ടുതവണ നനയ്ക്കുക, നേരിട്ടല്ലാത്ത വെളിച്ചത്തിൽ വയ്ക്കുക, മാസത്തിലൊരിക്കൽ വളം നൽകുക.'],
            'FERT'  => ['Mix a handful into the soil around the plant every 3–4 weeks. Keep the bag dry.', 'ഓരോ 3–4 ആഴ്ചയിലും ചെടിയുടെ ചുറ്റും മണ്ണിൽ ഒരു പിടി ചേർക്കുക.'],
        ];
        foreach ($guides as $code => [$en, $ml]) {
            ProductCategory::where('company_id', $company->id)->where('code', $code)->whereNull('care_guide_en')
                ->update(['care_guide_en' => $en, 'care_guide_ml' => $ml]);
        }
    }

    /** One big purchase for the first eight products + a spread of sales over the last 30 days. */
    private function volume(Company $company): void
    {
        if (Sale::query()->where('company_id', $company->id)->where('notes', 'TESTDATA')->exists()) {
            return;
        }
        $supplier = Supplier::forCompany($company->id)->orderBy('id')->first();
        $products = Product::forCompany($company->id)->where('status', 'active')->orderBy('id')->take(8)->get();
        $customers = Customer::forCompany($company->id)->orderBy('id')->take(4)->get();
        if (! $supplier || $products->count() < 4 || $customers->isEmpty()) {
            throw new \RuntimeException('needs a supplier, 4 products and a customer');
        }

        $purchase = app(CreatePurchase::class)->handle($company->id, [
            'supplier_id'   => $supplier->id,
            'purchase_date' => now()->subDays(32)->toDateString(),
            'invoice_no'    => 'TEST-STOCK-'.$company->id,
            'is_interstate' => false,
            'items'         => $products->map(fn ($p) => [
                'product_id' => $p->id, 'qty' => 200, 'rate' => max(1, (float) $p->cost_price), 'gst_rate' => (float) $p->gst_rate,
            ])->all(),
        ], $this->userId);
        app(ConfirmPurchase::class)->handle($purchase, $this->userId);

        $modes = ['cash', 'upi', 'card', 'credit'];
        for ($i = 0; $i < 12; $i++) {
            $p = $products[$i % $products->count()];
            $sale = app(CreateSale::class)->handle($company->id, [
                'customer_id'   => $customers[$i % $customers->count()]->id,
                'sale_date'     => now()->subDays(30 - $i * 2)->toDateString(),
                'payment_mode'  => $modes[$i % 4],
                'amount_paid'   => $modes[$i % 4] === 'credit' ? 0 : null,
                'is_interstate' => false,
                'notes'         => 'TESTDATA',
                'items'         => [['product_id' => $p->id, 'qty' => 2 + ($i % 5), 'rate' => max(1, (float) $p->retail_price), 'gst_rate' => (float) $p->gst_rate]],
            ], $this->userId);
            app(ConfirmSale::class)->handle($sale, $this->userId);
        }
    }

    /**
     * Fertiliser bought in 50 kg bags: buy 10 bags (= 500 kg), open 1 bag and split it fully into
     * 30 × 1 kg + 40 × 0.5 kg packets (30 + 20 = 50 kg, nothing left over).
     */
    private function packSplit(Company $company): void
    {
        if (Product::forCompany($company->id)->where('sku', 'FRT-BAG50')->exists()) {
            return;
        }
        $supplier = Supplier::forCompany($company->id)->orderBy('id')->first();
        $unitBag = ProductUnit::where('company_id', $company->id)->where('code', 'BAG')->value('id');
        $category = ProductCategory::where('company_id', $company->id)->where('code', 'FERT')->value('id');
        $brand = ProductBrand::where('company_id', $company->id)->where('code', 'GEN')->value('id');
        if (! $supplier) {
            throw new \RuntimeException('no supplier');
        }

        $bag = Product::create([
            'company_id' => $company->id, 'sku' => 'FRT-BAG50', 'name' => 'NPK Fertiliser 50 kg Bag',
            'category_id' => $category, 'brand_id' => $brand, 'unit_id' => $unitBag,
            'gst_rate' => 5, 'cost_price' => 1250, 'mrp' => 1800, 'retail_price' => 1700, 'wholesale_price' => 1500, 'dealer_price' => 1400,
            'reorder_level' => 2, 'opening_stock' => 0, 'current_stock' => 0, 'status' => 'active',
            'pack_size' => 50, 'pack_unit' => 'kg',
        ]);

        $purchase = app(CreatePurchase::class)->handle($company->id, [
            'supplier_id' => $supplier->id, 'purchase_date' => now()->subDays(10)->toDateString(),
            'invoice_no' => 'TEST-FERT-'.$company->id, 'is_interstate' => false,
            'items' => [['product_id' => $bag->id, 'qty' => 10, 'rate' => 1250, 'gst_rate' => 5, 'pack_size' => 50, 'pack_unit' => 'kg']],
        ], $this->userId);
        app(ConfirmPurchase::class)->handle($purchase, $this->userId);

        $batch = ProductBatch::forCompany($company->id)->where('product_id', $bag->id)->where('remaining_qty', '>', 0)->orderBy('id')->first();
        if (! $batch) {
            throw new \RuntimeException('purchase created no batch');
        }
        $kg = ProductUnit::where('company_id', $company->id)->whereRaw('LOWER(short_name) = ?', ['kg'])->value('id');

        $svc = app(BulkSplitService::class);
        $split = $svc->create($company->id, [
            'source_product_id' => $bag->id, 'source_batch_id' => $batch->id, 'source_qty' => 1,
            'split_date' => now()->subDays(8)->toDateString(), 'split_mode' => 'pack',
            'auto_create_products' => true, 'markup_percent' => 40,
            'items' => [
                ['qty' => 30, 'size' => 1,   'weight' => 1,   'unit_id' => $kg, 'split_label' => '1 kg'],
                ['qty' => 40, 'size' => 0.5, 'weight' => 0.5, 'unit_id' => $kg, 'split_label' => '0.5 kg'],
            ],
            'notes' => 'TESTDATA pack split',
        ], $this->userId);
        $svc->confirm($split, $this->userId);

        // A second bag left as a saved draft so the list shows both states.
        $svc->create($company->id, [
            'source_product_id' => $bag->id, 'source_batch_id' => $batch->id, 'source_qty' => 1,
            'split_date' => now()->toDateString(), 'split_mode' => 'pack', 'auto_create_products' => true,
            'items' => [['qty' => 10, 'size' => 5, 'weight' => 5, 'unit_id' => $kg, 'split_label' => '5 kg']],
            'notes' => 'TESTDATA draft split',
        ], $this->userId);
    }

    /** Cash/bank payments and receipts through the same accounting engine the Expenses page uses. */
    private function expenses(Company $company): void
    {
        $location = Location::where('company_id', $company->id)->orderByDesc('is_default')->first();
        app(\App\Services\ChartOfAccountsService::class)->ensureForCompany($company->id);
        $expense = LedgerAccount::forCompany($company->id)->where('account_type', 'expense')->orderBy('code')->first();
        $income = LedgerAccount::forCompany($company->id)->where('account_type', 'income')->orderBy('code')->first();
        if (! $expense) {
            throw new \RuntimeException('no expense ledger heads');
        }
        $engine = app(AccountingEngine::class);
        $rows = [
            ['cash_payment', 450, $expense, 12, 'Transport — TESTDATA'],
            ['bank_payment', 3200, $expense, 9, 'Shop rent part — TESTDATA'],
            ['cash_payment', 180, $expense, 5, 'Tea & refreshments — TESTDATA'],
        ];
        if ($income) {
            $rows[] = ['cash_receipt', 600, $income, 3, 'Scrap sale — TESTDATA'];
        }
        foreach ($rows as [$type, $amount, $head, $daysAgo, $note]) {
            $engine->post($company->id, [
                'voucher_date' => now()->subDays($daysAgo)->toDateString(), 'voucher_type' => $type, 'amount' => $amount,
                'counterpart_account_id' => $head->id, 'location_id' => $location?->id,
                'narration' => $note, 'source_type' => 'expense',
            ], $this->userId);
        }
    }

    /** Landscape division: one project in every stage, with estimate + revision, work entries, commissions, a daily sheet. */
    private function landscape(Company $company): void
    {
        if (LandscapeProject::where('company_id', $company->id)->where('project_no', 'like', 'LP-TEST-%')->exists()) {
            return;
        }
        $customer = Customer::forCompany($company->id)->orderBy('id')->first();
        $location = Location::where('company_id', $company->id)->where('is_landscape', true)->first()
            ?? Location::where('company_id', $company->id)->orderByDesc('is_default')->first();
        $plant = Product::forCompany($company->id)->where('sku', 'PLT-ARECA')->first();

        $projects = [
            ['LP-TEST-001', 'Villa front garden — Palakkad', 'outdoor_landscaping', 'enquiry', 1800],
            ['LP-TEST-002', 'Apartment balcony indoor garden', 'indoor_landscaping', 'quoted', 320],
            ['LP-TEST-003', 'Resort lawn & hedge planting', 'contract_planting', 'in_progress', 5200],
            ['LP-TEST-004', 'Courtyard garden modification', 'garden_modification', 'completed', 900],
        ];
        foreach ($projects as [$no, $title, $service, $status, $area]) {
            $project = LandscapeProject::create([
                'company_id' => $company->id, 'location_id' => $location?->id, 'customer_id' => $customer?->id,
                'project_no' => $no, 'title' => $title, 'customer_name' => $customer?->name ?? 'Test Client', 'customer_phone' => $customer?->phone ?? '9999999999',
                'service_type' => $service, 'site_address' => 'Palakkad, Kerala', 'site_area_sqft' => $area,
                'visit_date' => now()->subDays(25)->toDateString(), 'status' => $status, 'notes' => 'TESTDATA', 'created_by' => $this->userId,
            ]);
            if ($status === 'enquiry') {
                continue;
            }

            // Estimate with a revision: rev 1 superseded, rev 2 current (approved once the work has started).
            $rate = 85;
            $approvedStatus = in_array($status, ['in_progress', 'completed'], true) ? 'approved' : 'sent';
            foreach ([1, 2] as $rev) {
                $plants = 40 * 120 + ($rev === 2 ? 1500 : 0);
                $planting = 6000;
                $service_charge = 8000;
                $subtotal = $area * $rate + $plants + $planting + $service_charge;
                $discount = $rev === 2 ? 5000 : 0;
                $gst = round(($subtotal - $discount) * 0.18, 2);
                $est = LandscapeEstimate::create([
                    'company_id' => $company->id, 'project_id' => $project->id, 'revision' => $rev, 'estimate_no' => $no.'-R'.$rev,
                    'area_sqft' => $area, 'rate_per_sqft' => $rate, 'planting_cost' => $planting, 'service_charge' => $service_charge, 'other_charge' => 0,
                    'gst_percent' => 18, 'subtotal' => $subtotal, 'gst_amount' => $gst, 'discount' => $discount, 'total' => $subtotal - $discount + $gst,
                    'status' => $rev === 1 ? 'superseded' : $approvedStatus, 'valid_until' => now()->addDays(15)->toDateString(),
                    'notes' => $rev === 1 ? 'First quote' : 'Revised after site meeting', 'sent_at' => now()->subDays(20), 'approved_at' => $rev === 2 && $approvedStatus === 'approved' ? now()->subDays(15) : null,
                    'created_by' => $this->userId,
                ]);
                $est->items()->createMany([
                    ['kind' => 'plant', 'name' => $plant?->name ?? 'Areca Palm', 'product_id' => $plant?->id, 'qty' => 40, 'unit' => 'nos', 'rate' => 120, 'amount' => 4800, 'sort' => 1],
                    ['kind' => 'material', 'name' => 'Organic potting mix', 'product_id' => null, 'qty' => 20, 'unit' => 'bag', 'rate' => 150, 'amount' => 3000, 'sort' => 2],
                ]);
                if ($rev === 2 && $approvedStatus === 'approved') {
                    $project->update([
                        'approved_estimate_id' => $est->id, 'approved_at' => now()->subDays(15), 'quoted_amount' => $est->total, 'advance_received' => 20000,
                        'work_order_no' => 'WO-'.$no, 'work_order_date' => now()->subDays(14)->toDateString(), 'start_date' => now()->subDays(12)->toDateString(),
                    ]);
                } elseif ($rev === 2) {
                    $project->update(['quoted_amount' => $est->total]);
                }
            }

            if (! in_array($status, ['in_progress', 'completed'], true)) {
                continue;
            }

            // Daily labour and expenses over the last days.
            for ($d = 8; $d >= 1; $d--) {
                $date = now()->subDays($d)->toDateString();
                LandscapeWorkEntry::create(['company_id' => $company->id, 'project_id' => $project->id, 'work_date' => $date, 'type' => 'labour', 'name' => 'Mason / helpers', 'qty' => 3, 'rate' => 800, 'amount' => 2400, 'created_by' => $this->userId]);
                if ($d % 2 === 0) {
                    LandscapeWorkEntry::create(['company_id' => $company->id, 'project_id' => $project->id, 'work_date' => $date, 'type' => 'expense', 'category' => 'transport', 'name' => 'Pickup hire', 'qty' => 1, 'rate' => 1200, 'amount' => 1200, 'created_by' => $this->userId]);
                }
                if ($d === 6) {
                    LandscapeWorkEntry::create(['company_id' => $company->id, 'project_id' => $project->id, 'work_date' => $date, 'type' => 'expense', 'category' => 'material', 'name' => 'Sand, soil, pebbles', 'qty' => 1, 'rate' => 5400, 'amount' => 5400, 'created_by' => $this->userId]);
                }
            }

            LandscapeCommission::create(['company_id' => $company->id, 'project_id' => $project->id, 'user_id' => $this->userId, 'staff_name' => 'Site supervisor', 'role' => 'supervised', 'basis' => 'profit', 'percent' => 5, 'amount' => 0, 'status' => 'pending']);
            LandscapeCommission::create(['company_id' => $company->id, 'project_id' => $project->id, 'staff_name' => 'Enquiry brought by Rajan', 'role' => 'brought', 'basis' => 'fixed', 'amount' => 1500, 'status' => $status === 'completed' ? 'paid' : 'pending', 'paid_at' => $status === 'completed' ? now()->subDay() : null]);

            if ($status === 'completed') {
                $project->update(['status' => 'completed', 'end_date' => now()->subDay()->toDateString(), 'completed_at' => now()->subDay(), 'completion_note' => 'Handed over, client signed off. TESTDATA']);
            } else {
                $project->update(['status' => 'in_progress']);
            }
        }

        // One daily paper sheet.
        $site = LandscapeProject::where('company_id', $company->id)->where('project_no', 'LP-TEST-003')->first();
        if ($site) {
            LandscapeDailyStatement::create([
                'company_id' => $company->id, 'location_id' => $location?->id, 'statement_date' => now()->toDateString(), 'opening_balance' => 5000,
                'sites' => [['project_id' => $site->id, 'party_name' => $site->customer_name, 'work_type' => 'Lawn & hedge planting', 'sqft' => 5200, 'workers' => [['name' => 'Suresh', 'wage' => 800], ['name' => 'Biju', 'wage' => 800]], 'payments' => [['name' => 'Tea & food', 'amount' => 200]], 'materials' => [['name' => 'Sand', 'amount' => 600]], 'work_status' => 'Running', 'bill_amount' => 0, 'cash_received' => 10000]],
                'other_receipts' => [['name' => 'Advance from client', 'amount' => 10000]], 'other_payments' => [['name' => 'Fuel', 'amount' => 600]],
                'total_receipts' => 10000, 'total_payments' => 2200, 'closing_balance' => 12800, 'notes' => 'TESTDATA', 'created_by' => $this->userId,
            ]);
        }
    }
}
