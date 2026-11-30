<?php

namespace App\Support;

use App\Models\Product;

/**
 * "What does one pack contain?" for a product (10 kg, 50 pcs, 12 litre…), with the total for a quantity:
 * 10 bags × 50 kg = 500 kg. Display only — stock and billing still count packs.
 * Looks each product up once per request.
 */
class PackInfo
{
    /** @var array<string, array{0: ?float, 1: ?string}> */
    private static array $cache = [];

    /** @return array{pack_size: ?float, pack_unit: ?string, pack_total: ?float} */
    public static function for(?string $productId, float|int|string|null $qty): array
    {
        if (! $productId) {
            return ['pack_size' => null, 'pack_unit' => null, 'pack_total' => null];
        }
        if (! isset(self::$cache[$productId])) {
            $p = Product::query()->whereKey($productId)->first(['pack_size', 'pack_unit']);
            self::$cache[$productId] = [$p && (float) $p->pack_size > 0 ? (float) $p->pack_size : null, $p?->pack_unit];
        }
        [$size, $unit] = self::$cache[$productId];

        return [
            'pack_size'  => $size,
            'pack_unit'  => $size ? $unit : null,
            'pack_total' => $size ? round((float) $qty * $size, 3) : null,
        ];
    }
}
