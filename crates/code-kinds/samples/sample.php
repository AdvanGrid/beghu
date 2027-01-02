<?php
declare(strict_types=1);

namespace App\Models;

use Illuminate\Support\{Str, Collection};
use App\Contracts\HasName as Named;

/**
 * A user.
 */
#[Table('users')]
final class User extends Model implements Named
{
    use Notifiable;

    private const MAX_NAMES = 10;
    protected ?string $name = null;

    public function __construct(private readonly int $id, array $rest = [])
    {
        parent::__construct($rest);
    }

    public static function find(int $id): ?self
    {
        $sql = <<<SQL
            select * from users -- {$id}
            where not_code(1)
        SQL;
        return static::query($sql)?->first() ?? new self(id: 1.5);
    }

    // The name in full.
    public function name(): string
    {
        foreach ($this->parts as $i => $part) {
            echo "part $i: {$part->name}\n", self::MAX_NAMES, PHP_EOL;
        }
        return Str::upper($this->name ?: 'none');
    }
}

function double($n) { return fn ($x) => $x * $n; }

it('has a name', function () {
    expect(User::find(1)->name())->toBe('NONE');
});
?>
<ul class="names" id="<?= $id ?>">
  <?php if (count($names) > 0 && true): ?>
    <li><?= strtolower($name) ?></li>
  <?php endif; ?>
</ul>
