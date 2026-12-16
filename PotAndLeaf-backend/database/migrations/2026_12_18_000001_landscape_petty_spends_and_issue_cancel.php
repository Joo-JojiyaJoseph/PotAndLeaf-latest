<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Landscape: track how petty cash is spent (and unspent cash handed back), and allow a plant issue to be cancelled.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('landscape_petty_spends', function (Blueprint $t) {
            $t->uuid('id')->primary();
            $t->foreignId('company_id')->constrained()->cascadeOnDelete();
            $t->uuid('petty_cash_id');
            $t->uuid('project_id')->nullable();
            $t->string('kind', 10)->default('spend');     // spend | return (unspent cash handed back)
            $t->string('category', 20)->nullable();
            $t->string('what', 200)->nullable();
            $t->decimal('amount', 14, 2);
            $t->date('spent_on');
            $t->string('status', 10)->default('active');  // active | cancelled
            $t->string('voucher_group', 40)->nullable();
            $t->unsignedBigInteger('created_by')->nullable();
            $t->timestamps();
            $t->index('petty_cash_id');
        });

        Schema::table('landscape_work_entries', function (Blueprint $t) {
            $t->uuid('petty_spend_id')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('landscape_work_entries', function (Blueprint $t) {
            $t->dropColumn('petty_spend_id');
        });
        Schema::dropIfExists('landscape_petty_spends');
    }
};
