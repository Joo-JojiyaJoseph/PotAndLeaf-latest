<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Landscape: what the customer asked for at the enquiry (plan type, requirements, items, lead source),
 * the 2D / 3D plan files, terms on each quotation, a "rejected" quotation, and a note of the
 * WhatsApp bill / profit report sent when the work was completed.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('landscape_projects')) {
            Schema::table('landscape_projects', function (Blueprint $t) {
                if (! Schema::hasColumn('landscape_projects', 'lead_source')) {
                    $t->string('lead_source', 60)->nullable()->after('customer_phone');
                    $t->string('plan_type', 10)->default('none')->after('lead_source');     // none | 2d | 3d | both
                    $t->text('requirements')->nullable()->after('plan_type');                // what the customer wants
                    $t->text('items_needed')->nullable()->after('requirements');             // plants / items they asked for
                    $t->json('plan_files')->nullable()->after('items_needed');               // [{path, url, name}]
                    $t->timestamp('report_sent_at')->nullable();
                }
            });
        }
        if (Schema::hasTable('landscape_estimates')) {
            Schema::table('landscape_estimates', function (Blueprint $t) {
                if (! Schema::hasColumn('landscape_estimates', 'terms')) {
                    $t->text('terms')->nullable()->after('notes');
                    $t->timestamp('rejected_at')->nullable();
                    $t->string('reject_reason', 255)->nullable();
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('landscape_projects')) {
            Schema::table('landscape_projects', fn (Blueprint $t) => $t->dropColumn(['lead_source', 'plan_type', 'requirements', 'items_needed', 'plan_files', 'report_sent_at']));
        }
        if (Schema::hasTable('landscape_estimates')) {
            Schema::table('landscape_estimates', fn (Blueprint $t) => $t->dropColumn(['terms', 'rejected_at', 'reject_reason']));
        }
    }
};
