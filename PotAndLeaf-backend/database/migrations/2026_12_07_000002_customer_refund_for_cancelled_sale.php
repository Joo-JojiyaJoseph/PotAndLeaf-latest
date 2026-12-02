<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** A refund can also be for a cancelled bill (money handed back when a paid sale is cancelled). */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('customer_refunds') && ! Schema::hasColumn('customer_refunds', 'sale_id')) {
            Schema::table('customer_refunds', function (Blueprint $table) {
                $table->uuid('sale_id')->nullable()->index();
            });
        }
    }

    public function down(): void
    {
        Schema::table('customer_refunds', function (Blueprint $table) {
            $table->dropColumn('sale_id');
        });
    }
};
