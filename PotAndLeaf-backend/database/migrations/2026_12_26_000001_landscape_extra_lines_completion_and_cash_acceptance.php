<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * 26 Dec 2026 client list:
 *  - quotation: several named extra-expense lines;
 *  - final bill: several named lines to add or take off;
 *  - work completion details (who took over, remarks, final measured area);
 *  - cash sent to a branch waits for that branch to accept it.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('landscape_estimates') && ! Schema::hasColumn('landscape_estimates', 'extra_charges')) {
            Schema::table('landscape_estimates', fn (Blueprint $t) => $t->json('extra_charges')->nullable());
        }
        if (Schema::hasTable('landscape_projects')) {
            Schema::table('landscape_projects', function (Blueprint $t) {
                if (! Schema::hasColumn('landscape_projects', 'bill_lines')) {
                    $t->json('bill_lines')->nullable();
                }
                if (! Schema::hasColumn('landscape_projects', 'completion_details')) {
                    $t->json('completion_details')->nullable();
                }
            });
        }
        if (! Schema::hasTable('cash_transfer_requests')) {
            Schema::create('cash_transfer_requests', function (Blueprint $t) {
                $t->uuid('id')->primary();
                $t->foreignId('company_id')->constrained()->cascadeOnDelete();
                $t->uuid('group_id')->index();                 // the voucher group of the sending side
                $t->foreignUuid('from_location_id')->constrained('locations')->cascadeOnDelete();
                $t->foreignUuid('to_location_id')->constrained('locations')->cascadeOnDelete();
                $t->decimal('amount', 14, 2);
                $t->date('transfer_date');
                $t->string('purpose', 40)->default('general');  // general | petty_cash
                $t->string('narration', 500)->nullable();
                $t->string('status', 20)->default('pending');   // pending | accepted | rejected | cancelled
                $t->foreignId('requested_by')->nullable()->constrained('users')->nullOnDelete();
                $t->foreignId('decided_by')->nullable()->constrained('users')->nullOnDelete();
                $t->timestamp('decided_at')->nullable();
                $t->string('decision_note', 300)->nullable();
                $t->timestamps();
                $t->index(['company_id', 'status']);
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('cash_transfer_requests');
    }
};
