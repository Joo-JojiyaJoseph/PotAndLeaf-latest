<?php

namespace Database\Seeders;

use App\Models\Company;
use App\Models\Customer;
use App\Models\LandscapeCommission;
use App\Models\LandscapeEstimate;
use App\Models\LandscapePayment;
use App\Models\LandscapePettyCash;
use App\Models\LandscapePettySpend;
use App\Models\LandscapeProject;
use App\Models\LandscapeProjectChange;
use App\Models\LandscapeWorkEntry;
use App\Models\Location;
use App\Models\Product;
use App\Models\User;
use Illuminate\Database\Seeder;

/**
 * Landscape demo data: one project in every stage, so every screen has something to show.
 *
 *   php artisan db:seed --class=LandscapeDemoSeeder
 *
 * - Safe to run again: projects whose number starts with LSP-DEMO are skipped if they already exist.
 * - Uses the landscape branch of each company (marks the default branch as the landscape division if none is set).
 * - Demo rows are written straight to the landscape tables. They are NOT posted to the accounts
 *   (no vouchers), so bank / cash books stay untouched. Do not run on live data.
 */
class LandscapeDemoSeeder extends Seeder
{
    public function run(): void
    {
        $admin = User::where('is_super_admin', true)->first() ?? User::first();
        Company::orderBy('id')->each(fn (Company $c) => $this->forCompany($c, $admin?->id));
        $this->command?->info('Landscape demo data ready (projects LSP-DEMO-001 to 006).');
    }

    private function forCompany(Company $company, ?int $userId): void
    {
        if (LandscapeProject::where('company_id', $company->id)->where('project_no', 'like', 'LSP-DEMO-%')->exists()) {
            return;
        }
        $location = Location::where('company_id', $company->id)->where('is_landscape', true)->first();
        if (! $location) {
            $location = Location::where('company_id', $company->id)->orderByDesc('is_default')->first();
            $location?->update(['is_landscape' => true]);
        }
        $customers = Customer::forCompany($company->id)->orderBy('id')->limit(4)->get();
        $plant = Product::forCompany($company->id)->where('sku', 'PLT-ARECA')->first();
        $bamboo = Product::forCompany($company->id)->where('sku', 'ART-BAMBOO')->first();
        $names = [['Anitha Menon', '9846011122'], ['City Garden Dealers', '9447022233'], ['Rahul Varma', '9744033344'], ['Hotel Green Leaf', '9895044455'], ['Dr. Suresh Kumar', '9961055566'], ['Meera Nair', '9072066677']];

        // [no, title, service, status, area sq ft, lead source, plan wanted]
        $defs = [
            ['LSP-DEMO-001', 'Villa front garden', 'outdoor_landscaping', 'enquiry', 1800, 'Phone call', '2d'],
            ['LSP-DEMO-002', 'Apartment balcony garden', 'indoor_landscaping', 'quoted', 320, 'Walk-in', 'none'],
            ['LSP-DEMO-003', 'Clinic courtyard makeover', 'garden_modification', 'approved', 900, 'Reference', '3d'],
            ['LSP-DEMO-004', 'Resort lawn and hedge', 'contract_planting', 'in_progress', 5200, 'Instagram', '3d'],
            ['LSP-DEMO-005', 'Terrace garden', 'outdoor_landscaping', 'completed', 700, 'Website', '2d'],
            ['LSP-DEMO-006', 'School entrance garden', 'outdoor_landscaping', 'enquiry', 1200, 'Phone call', 'none'],
        ];

        foreach ($defs as $i => [$no, $title, $service, $status, $area, $lead, $plan]) {
            $cust = $customers[$i % max(1, $customers->count())] ?? null;
            [$cname, $cphone] = $names[$i];
            $project = LandscapeProject::create([
                'company_id' => $company->id, 'location_id' => $location?->id, 'customer_id' => $cust?->id,
                'project_no' => $no, 'title' => $title, 'customer_name' => $cust?->name ?? $cname, 'customer_phone' => $cust?->phone ?: $cphone,
                'service_type' => $service, 'site_address' => 'Near the bus stand, Palakkad', 'site_area_sqft' => $area,
                'visit_date' => now()->subDays(30 - $i)->toDateString(), 'status' => $status === 'in_progress' || $status === 'completed' ? 'approved' : $status,
                'lead_source' => $lead, 'plan_type' => $plan, 'requirements' => 'Low-maintenance garden with seating corner and lighting.', 'items_needed' => 'Areca palm, bamboo, pebbles, lawn grass',
                'notes' => 'DEMO', 'created_by' => $userId,
            ]);
            if (in_array($status, ['enquiry'], true)) {
                continue;
            }

            // One quotation per job (a draft revision is not kept here).
            $rate = 85;
            $plants = 40 * 120;
            $mat = 20 * 150;
            $planting = 6000;
            $service_charge = 8000;
            $subtotal = $area * $rate + $plants + $mat + $planting + $service_charge;
            $discount = 2000;
            $gst = round(($subtotal - $discount) * 0.18, 2);
            $accepted = in_array($status, ['approved', 'in_progress', 'completed'], true);
            $est = LandscapeEstimate::create([
                'company_id' => $company->id, 'project_id' => $project->id, 'revision' => 1, 'estimate_no' => $no.'-Q1',
                'area_sqft' => $area, 'rate_per_sqft' => $rate, 'planting_cost' => $planting, 'service_charge' => $service_charge, 'other_charge' => 0,
                'gst_percent' => 18, 'subtotal' => $subtotal, 'gst_amount' => $gst, 'discount' => $discount, 'total' => $subtotal - $discount + $gst,
                'status' => $accepted ? 'approved' : 'sent', 'valid_until' => now()->addDays(15)->toDateString(), 'terms' => '50% advance, balance on completion. Plants carry a 30-day replacement.',
                'sent_at' => now()->subDays(20), 'approved_at' => $accepted ? now()->subDays(15) : null, 'created_by' => $userId,
            ]);
            $est->items()->createMany([
                ['kind' => 'plant', 'name' => $plant?->name ?? 'Areca Palm', 'product_id' => $plant?->id, 'qty' => 40, 'unit' => 'nos', 'rate' => 120, 'amount' => $plants, 'sort' => 1],
                ['kind' => 'material', 'name' => $bamboo?->name ?? 'Organic potting mix', 'product_id' => $bamboo?->id, 'qty' => 20, 'unit' => 'nos', 'rate' => 150, 'amount' => $mat, 'sort' => 2],
            ]);
            $project->update(['quoted_amount' => $est->total]);
            if (! $accepted) {
                $project->update(['status' => 'quoted']);

                continue;
            }

            $project->update([
                'approved_estimate_id' => $est->id, 'approved_at' => now()->subDays(15), 'advance_received' => 20000,
                'work_order_no' => 'WO-'.$no, 'work_order_date' => now()->subDays(14)->toDateString(), 'work_order_terms' => 'Work starts after the advance. Changes are billed as agreed.',
            ]);
            if ($status === 'approved') {
                continue;
            }

            // Signed, started, and a week of daily work.
            $project->update(['signed_at' => now()->subDays(13), 'start_date' => now()->subDays(12)->toDateString(), 'status' => 'in_progress']);
            LandscapePayment::create(['company_id' => $company->id, 'project_id' => $project->id, 'amount' => 20000, 'mode' => 'upi', 'paid_on' => now()->subDays(14)->toDateString(), 'note' => 'Advance', 'status' => 'received', 'created_by' => $userId]);
            for ($d = 8; $d >= 1; $d--) {
                $date = now()->subDays($d)->toDateString();
                LandscapeWorkEntry::create(['company_id' => $company->id, 'project_id' => $project->id, 'work_date' => $date, 'type' => 'labour', 'name' => 'Mason and helpers', 'qty' => 3, 'rate' => 800, 'amount' => 2400, 'created_by' => $userId]);
                if ($d % 2 === 0) {
                    LandscapeWorkEntry::create(['company_id' => $company->id, 'project_id' => $project->id, 'work_date' => $date, 'type' => 'expense', 'category' => 'transport', 'name' => 'Pickup hire', 'qty' => 1, 'rate' => 1200, 'amount' => 1200, 'created_by' => $userId]);
                }
                if ($d === 6) {
                    LandscapeWorkEntry::create(['company_id' => $company->id, 'project_id' => $project->id, 'work_date' => $date, 'type' => 'expense', 'category' => 'material', 'name' => 'Sand, soil and pebbles', 'qty' => 1, 'rate' => 5400, 'amount' => 5400, 'created_by' => $userId]);
                }
            }

            // A change in the work: more plants and a lighting extra, kept in the history with old and new values.
            $before = (float) $est->total;
            $e1 = round(10 * 120 * 1.18, 2);
            LandscapeProjectChange::create(['company_id' => $company->id, 'project_id' => $project->id, 'kind' => 'plant', 'item_name' => $plant?->name ?? 'Areca Palm', 'old_value' => '40 nos', 'new_value' => '50 nos', 'old_number' => 40, 'new_number' => 50,
                'price_before' => $before, 'price_effect' => $e1, 'price_after' => $before + $e1, 'reason' => 'Customer wanted a thicker green border', 'changed_on' => now()->subDays(6)->toDateString(), 'changed_by' => $userId]);
            LandscapeProjectChange::create(['company_id' => $company->id, 'project_id' => $project->id, 'kind' => 'other', 'item_name' => 'Garden lighting', 'old_value' => 'None', 'new_value' => '6 spike lights', 'price_before' => $before + $e1, 'price_effect' => 4500, 'price_after' => $before + $e1 + 4500,
                'reason' => 'Added at the customer\'s request', 'changed_on' => now()->subDays(3)->toDateString(), 'changed_by' => $userId]);

            // Petty cash for the whole project, with a spend charged to it.
            if ($location) {
                $petty = LandscapePettyCash::create(['company_id' => $company->id, 'location_id' => $location->id, 'project_id' => $project->id, 'scope' => 'project', 'given_to' => $project->title, 'amount' => 3000, 'given_on' => now()->subDays(7)->toDateString(), 'note' => 'Site small purchases', 'status' => 'given', 'created_by' => $userId]);
                LandscapePettySpend::create(['company_id' => $company->id, 'petty_cash_id' => $petty->id, 'project_id' => $project->id, 'kind' => 'spend', 'category' => 'other', 'what' => 'Binding wire and tools', 'amount' => 850, 'spent_on' => now()->subDays(5)->toDateString(), 'status' => 'active', 'created_by' => $userId]);
            }
            LandscapeCommission::create(['company_id' => $company->id, 'project_id' => $project->id, 'user_id' => $userId, 'staff_name' => 'Site supervisor', 'role' => 'supervised', 'basis' => 'profit', 'percent' => 5, 'amount' => 0, 'status' => 'pending']);

            if ($status === 'completed') {
                LandscapePayment::create(['company_id' => $company->id, 'project_id' => $project->id, 'amount' => 30000, 'mode' => 'bank', 'paid_on' => now()->subDays(2)->toDateString(), 'note' => 'Part payment on completion', 'status' => 'received', 'created_by' => $userId]);
                $project->update(['status' => 'completed', 'end_date' => now()->subDay()->toDateString(), 'completed_at' => now()->subDay(), 'completion_note' => 'Handed over. Customer happy.', 'extra_amount' => 1500, 'extra_note' => 'Extra soil filling', 'final_discount' => 1000]);
            }
        }
    }
}
