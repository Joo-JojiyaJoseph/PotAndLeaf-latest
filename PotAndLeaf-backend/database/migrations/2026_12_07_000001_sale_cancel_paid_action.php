<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** What happened to the money already paid when a confirmed sale was cancelled: refunded by hand, or kept as customer advance. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('sales', function (Blueprint $table) {
            if (! Schema::hasColumn('sales', 'cancel_paid_action')) {
                $table->string('cancel_paid_action', 20)->nullable();
                $table->decimal('cancel_paid_amount', 14, 2)->default(0);
            }
        });
    }

    public function down(): void
    {
        Schema::table('sales', function (Blueprint $table) {
            $table->dropColumn(['cancel_paid_action', 'cancel_paid_amount']);
        });
    }
};
