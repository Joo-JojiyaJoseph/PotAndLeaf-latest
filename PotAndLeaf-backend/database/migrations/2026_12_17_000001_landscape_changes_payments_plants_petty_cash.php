<?php

use App\Models\Permission;
use App\Models\Role;
use App\Support\Rbac\PermissionRegistry;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Landscape: customer "signed" tick, final-bill extra amount / discount, change history during the work,
 * customer payments (credited straight to the main bank account), petty-cash advances to the landscape team,
 * and plants issued to / returned from a project (returns need approval).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('landscape_projects', function (Blueprint $t) {
            $t->timestamp('signed_at')->nullable();
            $t->unsignedBigInteger('signed_by')->nullable();
            $t->decimal('extra_amount', 14, 2)->default(0);
            $t->string('extra_note', 200)->nullable();
            $t->decimal('final_discount', 14, 2)->default(0);
        });

        Schema::table('landscape_work_entries', function (Blueprint $t) {
            $t->uuid('movement_id')->nullable();
        });

        Schema::create('landscape_project_changes', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->foreignId('company_id')->constrained()->cascadeOnDelete();
            $t->foreignUuid('project_id')->constrained('landscape_projects')->cascadeOnDelete();
            $t->string('kind', 12);               // area | plant | size | category | extra_work | other
            $t->string('item_name', 160)->nullable();
            $t->string('old_value', 160)->nullable();
            $t->string('new_value', 160)->nullable();
            $t->decimal('old_number', 14, 3)->nullable();
            $t->decimal('new_number', 14, 3)->nullable();
            $t->decimal('price_before', 14, 2)->default(0);
            $t->decimal('price_effect', 14, 2)->default(0);
            $t->decimal('price_after', 14, 2)->default(0);
            $t->text('reason')->nullable();
            $t->unsignedBigInteger('changed_by')->nullable();
            $t->timestamps();
            $t->index(['project_id', 'created_at']);
        });

        Schema::create('landscape_payments', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->foreignId('company_id')->constrained()->cascadeOnDelete();
            $t->foreignUuid('project_id')->constrained('landscape_projects')->cascadeOnDelete();
            $t->decimal('amount', 14, 2);
            $t->string('mode', 15)->default('cash');
            $t->date('paid_on');
            $t->string('note', 300)->nullable();
            $t->string('voucher_group', 40)->nullable();
            $t->string('status', 10)->default('received'); // received | cancelled
            $t->unsignedBigInteger('created_by')->nullable();
            $t->timestamps();
        });

        Schema::create('landscape_petty_cash', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->foreignId('company_id')->constrained()->cascadeOnDelete();
            $t->uuid('location_id')->nullable();
            $t->uuid('project_id')->nullable();
            $t->string('scope', 10)->default('person');   // person (in a project) | project (the whole project) | team (old entries)
            $t->unsignedBigInteger('user_id')->nullable();
            $t->string('given_to', 120);
            $t->decimal('amount', 14, 2);
            $t->date('given_on');
            $t->string('note', 300)->nullable();
            $t->string('status', 10)->default('given');   // given | cancelled
            $t->string('voucher_group', 40)->nullable();
            $t->unsignedBigInteger('created_by')->nullable();
            $t->timestamps();
        });

        Schema::create('landscape_plant_movements', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->foreignId('company_id')->constrained()->cascadeOnDelete();
            $t->foreignUuid('project_id')->constrained('landscape_projects')->cascadeOnDelete();
            $t->string('type', 8);                         // issue | return
            $t->string('movement_no', 30);
            $t->uuid('product_id');
            $t->string('product_name', 160);
            $t->decimal('qty', 12, 3);
            $t->decimal('cost_rate', 14, 2)->default(0);
            $t->decimal('bill_rate', 14, 2)->default(0);
            $t->decimal('amount', 14, 2)->default(0);      // qty × bill rate (a return takes this off what the customer owes)
            $t->uuid('location_id')->nullable();           // branch the plants came from / go back to
            $t->date('moved_on');
            $t->string('status', 10)->default('done');     // done | pending | rejected
            $t->string('note', 300)->nullable();
            $t->string('reject_reason', 300)->nullable();
            $t->unsignedBigInteger('requested_by')->nullable();
            $t->unsignedBigInteger('approved_by')->nullable();
            $t->timestamp('approved_at')->nullable();
            $t->timestamps();
            $t->index(['project_id', 'type']);
        });

        // Return approval permission (sales manager / company admin).
        foreach (PermissionRegistry::flat() as $row) {
            if ($row['name'] === 'landscape.approve_return') {
                Permission::firstOrCreate(['name' => $row['name']], ['id' => (string) Str::uuid(), 'module' => $row['module'], 'label' => $row['label']]);
            }
        }
        $ids = Permission::where('name', 'landscape.approve_return')->pluck('id');
        foreach (['manager', 'admin', 'administrator'] as $slug) {
            Role::where('slug', $slug)->first()?->permissions()->syncWithoutDetaching($ids);
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('landscape_plant_movements');
        Schema::dropIfExists('landscape_petty_cash');
        Schema::dropIfExists('landscape_payments');
        Schema::dropIfExists('landscape_project_changes');
        Schema::table('landscape_work_entries', fn (Blueprint $t) => $t->dropColumn('movement_id'));
        Schema::table('landscape_projects', fn (Blueprint $t) => $t->dropColumn(['signed_at', 'signed_by', 'extra_amount', 'extra_note', 'final_discount']));
    }
};
