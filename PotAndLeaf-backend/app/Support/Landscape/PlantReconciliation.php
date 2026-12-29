<?php

namespace App\Support\Landscape;

/**
 * Plants quoted (the approved quotation plus later quantity changes) against plants actually taken
 * (issues less approved returns).
 *
 * A return comes off the customer's bill only for plants that were billed: whatever was sent beyond
 * the quoted quantity is used up first, because the customer never paid for it.
 */
class PlantReconciliation
{
    /**
     * @param  iterable<array{product_id: ?string, name: string, qty: float|string}>  $lines  approved quotation lines
     * @param  iterable<array{name: ?string, qty: float|string|null}>  $changes  plant quantity changes, oldest first
     * @param  iterable<array{type: string, status: string, product_id: ?string, name: string, qty: float|string, amount: float|string}>  $moves
     * @return array{rows: list<array<string, mixed>>, returns_value: float}
     */
    public static function build(iterable $lines, iterable $changes, iterable $moves): array
    {
        $rows = [];
        $byName = [];
        $byProduct = [];
        $find = function (?string $productId, string $name) use (&$rows, &$byName, &$byProduct): int {
            $n = mb_strtolower(trim($name));
            $i = ($productId !== null ? ($byProduct[$productId] ?? null) : null) ?? $byName[$n] ?? null;
            if ($i === null) {
                $i = count($rows);
                $rows[] = ['name' => trim($name), 'quoted' => 0.0, 'issued' => 0.0, 'returned' => 0.0, 'pending' => 0.0, 'value' => 0.0];
                $byName[$n] = $i;
            }
            if ($productId !== null) {
                $byProduct[$productId] = $i;
            }

            return $i;
        };

        foreach ($lines as $l) {
            $rows[$find($l['product_id'] ?? null, $l['name'])]['quoted'] += (float) $l['qty'];
        }
        // A change states the new total for that plant, so it replaces the quoted figure.
        foreach ($changes as $c) {
            if (trim((string) ($c['name'] ?? '')) !== '' && ($c['qty'] ?? null) !== null) {
                $rows[$find(null, $c['name'])]['quoted'] = (float) $c['qty'];
            }
        }
        foreach ($moves as $m) {
            $i = $find($m['product_id'] ?? null, $m['name']);
            if ($m['type'] === 'issue' && $m['status'] === 'done') {
                $rows[$i]['issued'] += (float) $m['qty'];
            } elseif ($m['type'] === 'return' && $m['status'] === 'done') {
                $rows[$i]['returned'] += (float) $m['qty'];
                $rows[$i]['value'] += (float) $m['amount'];
            } elseif ($m['type'] === 'return' && $m['status'] === 'pending') {
                $rows[$i]['pending'] += (float) $m['qty'];
            }
        }

        $total = 0.0;
        $out = [];
        foreach ($rows as $r) {
            $extraSent = max(0.0, $r['issued'] - $r['quoted']);
            $billedBack = max(0.0, $r['returned'] - $extraSent);
            $deduct = $r['returned'] > 0 ? round($r['value'] * $billedBack / $r['returned'], 2) : 0.0;
            $total += $deduct;
            $net = round($r['issued'] - $r['returned'], 3);
            $out[] = [
                'name' => $r['name'], 'quoted' => round($r['quoted'], 3), 'issued' => round($r['issued'], 3),
                'returned' => round($r['returned'], 3), 'pending' => round($r['pending'], 3),
                'net' => $net, 'difference' => round($net - $r['quoted'], 3), 'deducted' => $deduct,
            ];
        }

        return ['rows' => $out, 'returns_value' => round($total, 2)];
    }
}
