<?php

namespace App\Support;

use App\Models\StockTransfer;
use App\Models\User;

/**
 * Who does what on a stock transfer:
 *  - approve / reject / redirect: the Company Admin (or HO) only;
 *  - dispatch: the sending branch or godown (plus Company Admin / HO);
 *  - receive: the receiving branch or godown (plus Company Admin / HO).
 */
class TransferAccess
{
    public static function isAdmin(?User $user, int|string|null $companyId): bool
    {
        if (! $user) {
            return false;
        }

        return (bool) $user->is_super_admin || ($companyId !== null && $user->hasRole('administrator', $companyId));
    }

    public static function mayApprove(?User $user, int|string|null $companyId): bool
    {
        return self::isAdmin($user, $companyId);
    }

    public static function atSender(?User $user, StockTransfer $t, int|string|null $companyId): bool
    {
        return self::isAdmin($user, $companyId) || ! $t->from_location_id || (string) BranchScope::id() === (string) $t->from_location_id;
    }

    public static function atReceiver(?User $user, StockTransfer $t, int|string|null $companyId): bool
    {
        return self::isAdmin($user, $companyId) || ! $t->to_location_id || (string) BranchScope::id() === (string) $t->to_location_id;
    }
}
