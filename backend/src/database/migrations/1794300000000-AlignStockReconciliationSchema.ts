import {
  MigrationInterface,
  QueryRunner,
  TableCheck,
  TableColumn,
  TableForeignKey,
} from 'typeorm';

/**
 * Aligns databases that ran an earlier revision of
 * CreateStockReconciliations1794200000000 with the current reconciliation
 * entities. The original migration is intentionally not edited: TypeORM
 * records it as executed and will not replay a changed migration.
 */
export class AlignStockReconciliationSchema1794300000000 implements MigrationInterface {
  name = 'AlignStockReconciliationSchema1794300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.addColumnIfMissing(
      queryRunner,
      'stock_reconciliation_products',
      new TableColumn({
        name: 'expected_stock_updated_at',
        type: 'timestamptz',
        isNullable: true,
      }),
    );

    for (const name of [
      'expected_imei',
      'expected_imei_number',
      'expected_serial_number',
    ]) {
      await this.addColumnIfMissing(
        queryRunner,
        'stock_reconciliation_units',
        new TableColumn({
          name,
          type: 'varchar',
          length: '100',
          isNullable: true,
        }),
      );
    }

    await this.addCheckIfMissing(
      queryRunner,
      'stock_reconciliation_products',
      'CHK_stock_reconciliation_products_tracking',
      `"tracking_method_snapshot" IN ('QUANTITY', 'IMEI', 'SERIAL_NUMBER')`,
    );
    await this.addCheckIfMissing(
      queryRunner,
      'stock_reconciliation_products',
      'CHK_stock_reconciliation_products_count_status',
      `"count_status" IN ('PENDING', 'COUNTED', 'REVIEWED')`,
    );
    await this.addCheckIfMissing(
      queryRunner,
      'stock_reconciliation_units',
      'CHK_stock_reconciliation_units_type',
      `"identifier_type" IN ('IMEI', 'SERIAL_NUMBER')`,
    );
    await this.addCheckIfMissing(
      queryRunner,
      'stock_reconciliation_units',
      'CHK_stock_reconciliation_units_observation',
      `"observation" IN ('EXPECTED', 'COUNTED', 'MISSING', 'UNEXPECTED', 'DUPLICATE', 'INVALID', 'INELIGIBLE')`,
    );
    await this.addCheckIfMissing(
      queryRunner,
      'stock_reconciliation_units',
      'CHK_stock_reconciliation_units_ack',
      `NOT "acknowledged" OR ("observation" IN ('MISSING', 'UNEXPECTED') AND length(trim(coalesce("acknowledgement_reason", ''))) >= 3)`,
    );

    const foreignKeyDefinitions = [
      [
        'stock_reconciliation_products',
        'FK_stock_reconciliation_products_reconciliation',
        ['reconciliation_id'],
        'stock_reconciliations',
        ['id'],
      ],
      [
        'stock_reconciliation_units',
        'FK_stock_reconciliation_units_product',
        ['reconciliation_product_id'],
        'stock_reconciliation_products',
        ['id'],
      ],
      [
        'stock_reconciliation_events',
        'FK_stock_reconciliation_events_reconciliation',
        ['reconciliation_id'],
        'stock_reconciliations',
        ['id'],
      ],
    ] as const;
    for (const [
      tableName,
      name,
      columnNames,
      referencedTableName,
      referencedColumnNames,
    ] of foreignKeyDefinitions) {
      await this.validateForeignKeyDefinition(
        queryRunner,
        tableName,
        name,
        [...columnNames],
        referencedTableName,
        [...referencedColumnNames],
      );
    }

    await this.ensureRestrictForeignKey(
      queryRunner,
      'stock_reconciliation_products',
      'FK_stock_reconciliation_products_reconciliation',
      ['reconciliation_id'],
      'stock_reconciliations',
      ['id'],
    );
    await this.ensureRestrictForeignKey(
      queryRunner,
      'stock_reconciliation_units',
      'FK_stock_reconciliation_units_product',
      ['reconciliation_product_id'],
      'stock_reconciliation_products',
      ['id'],
    );
    await this.ensureRestrictForeignKey(
      queryRunner,
      'stock_reconciliation_events',
      'FK_stock_reconciliation_events_reconciliation',
      ['reconciliation_id'],
      'stock_reconciliations',
      ['id'],
    );
  }

  /**
   * This alignment migration is intentionally not reversible. The original
   * migration currently declares these columns and restrictive relationships,
   * while older databases may have received only part of that schema. A
   * generic down migration cannot know which objects belong to the original
   * migration and which were added here without risking data loss or restoring
   * cascading history deletion.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const reconciliationRows: { count: string }[] = await queryRunner.query(
      `SELECT count(*)::text AS count FROM "stock_reconciliations"`,
    );
    const productRows: { count: string }[] = await queryRunner.query(
      `SELECT count(*)::text AS count FROM "stock_reconciliation_products"`,
    );
    const unitRows: { count: string }[] = await queryRunner.query(
      `SELECT count(*)::text AS count FROM "stock_reconciliation_units"`,
    );
    const eventRows: { count: string }[] = await queryRunner.query(
      `SELECT count(*)::text AS count FROM "stock_reconciliation_events"`,
    );
    const movementRows: { count: string }[] = await queryRunner.query(
      `SELECT count(*)::text AS count FROM "stock_movements" WHERE "reference_type" = 'STOCK_RECONCILIATION'`,
    );

    const hasHistory = [
      reconciliationRows,
      productRows,
      unitRows,
      eventRows,
      movementRows,
    ].some((rows) => Number(rows[0]?.count ?? 0) > 0);

    if (hasHistory) {
      throw new Error(
        'Cannot revert Stock Reconciliation schema alignment while reconciliation history or ledger movements exist.',
      );
    }

    throw new Error(
      'Stock Reconciliation schema alignment is intentionally irreversible; restore a verified database backup instead of dropping shared schema objects.',
    );
  }

  private async addColumnIfMissing(
    queryRunner: QueryRunner,
    tableName: string,
    column: TableColumn,
  ): Promise<void> {
    const table = await queryRunner.getTable(tableName);
    if (!table) throw new Error(`Missing table ${tableName}.`);

    const existing = table.columns.find(
      (candidate) => candidate.name === column.name,
    );
    if (!existing) {
      await queryRunner.addColumn(tableName, column);
      return;
    }

    const actualType = this.normalizeType(existing.type);
    const expectedType = this.normalizeType(column.type);
    const actualLength = this.normalizeLength(existing.length);
    const expectedLength = this.normalizeLength(column.length);
    if (
      actualType !== expectedType ||
      actualLength !== expectedLength ||
      existing.isNullable !== column.isNullable
    ) {
      throw new Error(
        `Incompatible existing column ${tableName}.${column.name}: ` +
          `expected ${this.describeColumn(column)}, found ${this.describeColumn(existing)}.`,
      );
    }
  }

  private async addCheckIfMissing(
    queryRunner: QueryRunner,
    tableName: string,
    name: string,
    expression: string,
  ): Promise<void> {
    const table = await queryRunner.getTable(tableName);
    if (!table) throw new Error(`Missing table ${tableName}.`);
    const existing = table.checks.find((check) => check.name === name);
    if (!existing) {
      await queryRunner.createCheckConstraint(
        table,
        new TableCheck({ name, expression }),
      );
      return;
    }

    if (
      this.normalizeExpression(existing.expression ?? '') !==
      this.normalizeExpression(expression)
    ) {
      throw new Error(
        `Incompatible existing check constraint ${tableName}.${name}: ` +
          `expected ${expression}, found ${existing.expression ?? '<empty>'}.`,
      );
    }
  }

  private async ensureRestrictForeignKey(
    queryRunner: QueryRunner,
    tableName: string,
    name: string,
    columnNames: string[],
    referencedTableName: string,
    referencedColumnNames: string[],
  ): Promise<void> {
    const table = await queryRunner.getTable(tableName);
    if (!table) throw new Error(`Missing table ${tableName}.`);

    await this.validateForeignKeyDefinition(
      queryRunner,
      tableName,
      name,
      columnNames,
      referencedTableName,
      referencedColumnNames,
    );

    const sourceForeignKeys = table.foreignKeys.filter((foreignKey) =>
      this.sameIdentifiers(foreignKey.columnNames, columnNames),
    );
    const expectedForeignKey = sourceForeignKeys.find(
      (foreignKey) => foreignKey.name === name,
    );
    const intendedForeignKeys = sourceForeignKeys.filter((foreignKey) =>
      this.foreignKeyRelationshipMatches(
        foreignKey,
        referencedTableName,
        referencedColumnNames,
      ),
    );
    const correctNamedForeignKey =
      expectedForeignKey &&
      this.foreignKeyMatches(
        expectedForeignKey,
        referencedTableName,
        referencedColumnNames,
      );

    if (correctNamedForeignKey) {
      for (const foreignKey of intendedForeignKeys) {
        if (foreignKey.name !== name) {
          await queryRunner.dropForeignKey(table, foreignKey);
        }
      }
      return;
    }

    for (const foreignKey of intendedForeignKeys) {
      await queryRunner.dropForeignKey(table, foreignKey);
    }

    await queryRunner.createForeignKey(
      table,
      new TableForeignKey({
        name,
        columnNames,
        referencedTableName,
        referencedColumnNames,
        onDelete: 'RESTRICT',
      }),
    );
  }

  private async validateForeignKeyDefinition(
    queryRunner: QueryRunner,
    tableName: string,
    name: string,
    columnNames: string[],
    referencedTableName: string,
    referencedColumnNames: string[],
  ): Promise<void> {
    const table = await queryRunner.getTable(tableName);
    if (!table) throw new Error(`Missing table ${tableName}.`);

    const namedForeignKey = table.foreignKeys.find(
      (foreignKey) => foreignKey.name === name,
    );
    if (
      namedForeignKey &&
      (!this.sameIdentifiers(namedForeignKey.columnNames, columnNames) ||
        !this.foreignKeyRelationshipMatches(
          namedForeignKey,
          referencedTableName,
          referencedColumnNames,
        ))
    ) {
      throw new Error(
        `Incompatible foreign key ${tableName}.${name}: its columns or referenced table/columns do not match the required definition.`,
      );
    }

    const involvingForeignKeys = table.foreignKeys.filter((foreignKey) =>
      foreignKey.columnNames.some((column) =>
        columnNames.some(
          (sourceColumn) =>
            this.normalizeIdentifier(column) ===
            this.normalizeIdentifier(sourceColumn),
        ),
      ),
    );
    const compositeForeignKeys = involvingForeignKeys.filter(
      (foreignKey) =>
        !this.sameIdentifiers(foreignKey.columnNames, columnNames),
    );
    if (compositeForeignKeys.length > 0) {
      throw new Error(
        `Cannot safely align ${tableName}.${columnNames.join(',')}: ` +
          `composite foreign key(s) involve the source column(s): ${compositeForeignKeys.map((foreignKey) => foreignKey.name).join(', ')}.`,
      );
    }

    const incompatibleSourceForeignKeys = involvingForeignKeys.filter(
      (foreignKey) =>
        this.sameIdentifiers(foreignKey.columnNames, columnNames) &&
        !this.foreignKeyRelationshipMatches(
          foreignKey,
          referencedTableName,
          referencedColumnNames,
        ),
    );
    if (incompatibleSourceForeignKeys.length > 0) {
      throw new Error(
        `Cannot safely align ${tableName}.${columnNames.join(',')}: ` +
          `foreign key(s) with the same source column(s) reference a different table or column: ${incompatibleSourceForeignKeys.map((foreignKey) => foreignKey.name).join(', ')}.`,
      );
    }
  }

  private normalizeType(type: string): string {
    return type
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace('character varying', 'varchar')
      .replace('timestamp with time zone', 'timestamptz')
      .trim();
  }

  private describeColumn(column: TableColumn): string {
    const normalizedLength = this.normalizeLength(column.length);
    const length = normalizedLength ? `(${normalizedLength})` : '';
    return `${this.normalizeType(column.type)}${length} ${column.isNullable ? 'NULL' : 'NOT NULL'}`;
  }

  private normalizeLength(length: string | undefined): string | null {
    return length?.trim() ? length.trim() : null;
  }

  private normalizeExpression(expression: string): string {
    let source = this.removeSqlComments(expression);
    source = this.removeSupportedPostgresCasts(source);
    if (this.hasUnsupportedCastSyntax(source)) {
      throw new Error(
        'Unsupported CAST(...) syntax in PostgreSQL CHECK constraint comparison.',
      );
    }
    source = this.normalizeWhitespaceOutsideLiterals(source);
    source = this.normalizeTrimFunctionsOutsideLiterals(source);
    let normalized = this.normalizeSqlCasePreservingLiterals(source).trim();
    if (normalized.startsWith('check ')) {
      normalized = normalized.slice('check '.length).trim();
    }
    // PostgreSQL's pg_get_constraintdef may render `column IN (...)` as
    // `column = ANY (ARRAY[...])`. Normalize only these two known membership
    // forms; all other operators and expression structure remain strict.
    const protectedLiterals = this.protectSqlLiterals(normalized);
    normalized = this.normalizeMembershipExpressions(
      protectedLiterals.expression,
      protectedLiterals.literals,
    );
    normalized = this.restoreSqlLiterals(
      normalized,
      protectedLiterals.literals,
    );
    normalized = normalized.replace(/\(\s*([a-z_][a-z0-9_.]*)\s*\)/g, '$1');
    while (
      normalized.startsWith('(') &&
      normalized.endsWith(')') &&
      this.hasSingleOuterParentheses(normalized)
    ) {
      normalized = normalized.slice(1, -1).trim();
    }
    return normalized;
  }

  /**
   * Lowercase SQL keywords and unquoted identifiers without changing the
   * case-sensitive contents of SQL string literals. Double-quoted identifiers
   * retain their case while their delimiters are removed, so a quoted
   * uppercase identifier cannot be treated as the same as an unquoted one.
   */
  private normalizeSqlCasePreservingLiterals(value: string): string {
    let result = '';
    let singleQuoted = false;
    let doubleQuoted = false;
    let dollarQuote: string | null = null;

    for (let index = 0; index < value.length; index += 1) {
      if (dollarQuote) {
        if (value.startsWith(dollarQuote, index)) {
          result += dollarQuote;
          index += dollarQuote.length - 1;
          dollarQuote = null;
        } else {
          result += value[index];
        }
        continue;
      }
      const character = value[index];
      if (singleQuoted) {
        result += character;
        if (character === '\\' && value[index + 1] !== undefined) {
          result += value[index + 1];
          index += 1;
        } else if (character === "'" && value[index + 1] === "'") {
          result += value[index + 1];
          index += 1;
        } else if (character === "'") {
          singleQuoted = false;
        }
      } else if (doubleQuoted) {
        if (character === '"' && value[index + 1] === '"') {
          result += '"';
          index += 1;
        } else if (character === '"') {
          doubleQuoted = false;
        } else {
          result += character;
        }
      } else if (character === "'") {
        singleQuoted = true;
        result += character;
      } else if (character === '"') {
        doubleQuoted = true;
      } else if (character === '$') {
        const delimiter = this.readDollarQuoteDelimiter(value, index);
        if (delimiter) {
          dollarQuote = delimiter;
          result += delimiter;
          index += delimiter.length - 1;
        } else {
          result += character.toLowerCase();
        }
      } else {
        result += character.toLowerCase();
      }
    }

    if (singleQuoted || doubleQuoted || dollarQuote) {
      throw new Error(
        'Cannot compare a PostgreSQL CHECK expression with unterminated quoted syntax.',
      );
    }
    return result;
  }

  private normalizeWhitespaceOutsideLiterals(value: string): string {
    let result = '';
    let pendingSpace = false;
    let singleQuoted = false;
    let doubleQuoted = false;
    let dollarQuote: string | null = null;

    const appendOutside = (character: string): void => {
      if (pendingSpace && result.length > 0) result += ' ';
      pendingSpace = false;
      result += character;
    };

    for (let index = 0; index < value.length; index += 1) {
      if (dollarQuote) {
        if (value.startsWith(dollarQuote, index)) {
          result += dollarQuote;
          index += dollarQuote.length - 1;
          dollarQuote = null;
        } else {
          result += value[index];
        }
        continue;
      }
      const character = value[index];
      if (singleQuoted) {
        result += character;
        if (character === '\\' && value[index + 1] !== undefined) {
          result += value[index + 1];
          index += 1;
        } else if (character === "'" && value[index + 1] === "'") {
          result += value[index + 1];
          index += 1;
        } else if (character === "'") {
          singleQuoted = false;
        }
      } else if (doubleQuoted) {
        if (character === '"' && value[index + 1] === '"') {
          result += '"';
          index += 1;
        } else if (character === '"') {
          result += character;
          doubleQuoted = false;
        } else {
          result += character;
        }
      } else if (character === "'") {
        appendOutside(character);
        singleQuoted = true;
      } else if (character === '"') {
        appendOutside(character);
        doubleQuoted = true;
      } else if (/\s/.test(character)) {
        pendingSpace = true;
      } else if (character === '$') {
        const delimiter = this.readDollarQuoteDelimiter(value, index);
        if (delimiter) {
          appendOutside(delimiter);
          dollarQuote = delimiter;
          index += delimiter.length - 1;
        } else {
          appendOutside(character);
        }
      } else {
        appendOutside(character);
      }
    }

    if (singleQuoted || doubleQuoted || dollarQuote) {
      throw new Error(
        'Cannot normalize whitespace in an unterminated quoted SQL expression.',
      );
    }
    return result;
  }

  private normalizeTrimFunctionsOutsideLiterals(value: string): string {
    const protectedLiterals = this.protectSqlLiterals(value);
    return this.restoreSqlLiterals(
      protectedLiterals.expression
        .replace(/\btrim\s*\(\s*both\s+from\s+/g, 'trim(')
        .replace(/\bbtrim\s*\(/g, 'trim('),
      protectedLiterals.literals,
    );
  }

  private normalizeMembershipExpressions(
    value: string,
    literals: Map<string, string>,
  ): string {
    return value
      .replace(
        /\(*([a-z_][a-z0-9_.]*)\)*\s*=\s*any\s*\(\s*\(*array\[([^\]]*)\]\s*\)*\s*\)/g,
        (_match, column: string, values: string) =>
          `${column} in (${this.normalizeValueList(values, literals)})`,
      )
      .replace(
        /([a-z_][a-z0-9_.]*)\s+in\s*\(([^()]*)\)/g,
        (_match, column: string, values: string) =>
          `${column} in (${this.normalizeValueList(values, literals)})`,
      );
  }

  private protectSqlLiterals(value: string): {
    expression: string;
    literals: Map<string, string>;
  } {
    const literals = new Map<string, string>();
    let expression = '';
    let singleQuoted = false;
    let doubleQuoted = false;
    let dollarQuote: string | null = null;
    let start = -1;

    for (let index = 0; index < value.length; index += 1) {
      if (dollarQuote) {
        if (value.startsWith(dollarQuote, index)) {
          const end = index + dollarQuote.length;
          const token = `\u0001${literals.size}\u0002`;
          literals.set(token, value.slice(start, end));
          expression += token;
          index = end - 1;
          dollarQuote = null;
          start = -1;
        }
        continue;
      }
      const character = value[index];
      if (singleQuoted) {
        if (character === '\\' && value[index + 1] !== undefined) {
          index += 1;
        } else if (character === "'" && value[index + 1] === "'") {
          index += 1;
        } else if (character === "'") {
          const end = index + 1;
          const token = `\u0001${literals.size}\u0002`;
          literals.set(token, value.slice(start, end));
          expression += token;
          singleQuoted = false;
          start = -1;
        }
        continue;
      }
      if (doubleQuoted) {
        if (character === '"' && value[index + 1] === '"') {
          index += 1;
        } else if (character === '"') {
          const end = index + 1;
          const token = `\u0001${literals.size}\u0002`;
          literals.set(token, value.slice(start, end));
          expression += token;
          doubleQuoted = false;
          start = -1;
        }
        continue;
      }
      if (character === "'") {
        singleQuoted = true;
        start = index;
      } else if (character === '"') {
        doubleQuoted = true;
        start = index;
      } else if (character === '$') {
        const delimiter = this.readDollarQuoteDelimiter(value, index);
        if (delimiter) {
          dollarQuote = delimiter;
          start = index;
          index += delimiter.length - 1;
        } else {
          expression += character;
        }
      } else {
        expression += character;
      }
    }

    if (singleQuoted || doubleQuoted || dollarQuote || start !== -1) {
      throw new Error('Cannot protect an unterminated SQL string literal.');
    }
    return { expression, literals };
  }

  private restoreSqlLiterals(
    value: string,
    literals: Map<string, string>,
  ): string {
    let restored = value;
    for (const [token, literal] of literals) {
      restored = restored.split(token).join(literal);
    }
    return restored;
  }

  private normalizeValueList(
    values: string,
    literals: Map<string, string> = new Map(),
  ): string {
    const parts = this.splitTopLevelSqlList(values);
    if (parts.length === 0) {
      throw new Error('Cannot compare an empty PostgreSQL CHECK value list.');
    }
    return parts
      .map((value) => {
        const trimmed = value.trim();
        if (!trimmed) {
          throw new Error(
            'Cannot compare a PostgreSQL CHECK value list containing an empty value.',
          );
        }
        return {
          output: trimmed,
          sortKey: literals.get(trimmed) ?? trimmed,
        };
      })
      .sort((left, right) => left.sortKey.localeCompare(right.sortKey))
      .map((item) => item.output)
      .join(',');
  }

  /**
   * Split only commas at SQL expression depth zero. SQL strings, escaped
   * strings, dollar-quoted strings, and comments are handled explicitly so a
   * comma inside any of them cannot change the list structure.
   */
  private splitTopLevelSqlList(value: string): string[] {
    const parts: string[] = [];
    const source = this.removeSqlComments(value);
    let start = 0;
    let parentheses = 0;
    let brackets = 0;
    let quoted = false;
    let doubleQuoted = false;
    let dollarQuote: string | null = null;

    for (let index = 0; index < source.length; index += 1) {
      if (dollarQuote) {
        if (source.startsWith(dollarQuote, index)) {
          index += dollarQuote.length - 1;
          dollarQuote = null;
        }
        continue;
      }
      const character = source[index];
      if (quoted) {
        if (character === '\\' && source[index + 1] !== undefined) {
          index += 1;
        } else if (character === "'" && source[index + 1] === "'") {
          index += 1;
        } else if (character === "'") {
          quoted = false;
        }
        continue;
      }
      if (doubleQuoted) {
        if (character === '"' && source[index + 1] === '"') {
          index += 1;
        } else if (character === '"') {
          doubleQuoted = false;
        }
        continue;
      }
      if (character === "'") {
        quoted = true;
      } else if (character === '"') {
        doubleQuoted = true;
      } else if (character === '$') {
        const delimiter = this.readDollarQuoteDelimiter(source, index);
        if (delimiter) {
          dollarQuote = delimiter;
          index += delimiter.length - 1;
        }
      } else if (character === '(') {
        parentheses += 1;
      } else if (character === ')') {
        parentheses -= 1;
      } else if (character === '[') {
        brackets += 1;
      } else if (character === ']') {
        brackets -= 1;
      } else if (character === ',' && parentheses === 0 && brackets === 0) {
        parts.push(source.slice(start, index));
        start = index + 1;
      }
      if (parentheses < 0 || brackets < 0) {
        throw new Error(
          'Cannot compare an unbalanced PostgreSQL CHECK expression.',
        );
      }
    }

    if (
      quoted ||
      doubleQuoted ||
      dollarQuote ||
      parentheses !== 0 ||
      brackets !== 0
    ) {
      throw new Error(
        'Cannot compare an unbalanced PostgreSQL CHECK expression.',
      );
    }
    parts.push(source.slice(start));
    return parts;
  }

  private removeSupportedPostgresCasts(expression: string): string {
    const allowed = new Set([
      'text',
      'text[]',
      'character varying',
      'character varying[]',
      'varchar',
      'varchar[]',
    ]);
    let result = '';
    let singleQuoted = false;
    let doubleQuoted = false;
    let dollarQuote: string | null = null;

    for (let index = 0; index < expression.length; index += 1) {
      if (dollarQuote) {
        if (expression.startsWith(dollarQuote, index)) {
          result += dollarQuote;
          index += dollarQuote.length - 1;
          dollarQuote = null;
        } else {
          result += expression[index];
        }
        continue;
      }
      const character = expression[index];
      if (singleQuoted) {
        result += character;
        if (character === '\\' && expression[index + 1] !== undefined) {
          result += expression[index + 1];
          index += 1;
        } else if (character === "'" && expression[index + 1] === "'") {
          result += expression[index + 1];
          index += 1;
        } else if (character === "'") {
          singleQuoted = false;
        }
      } else if (doubleQuoted) {
        result += character;
        if (character === '"' && expression[index + 1] === '"') {
          result += expression[index + 1];
          index += 1;
        } else if (character === '"') {
          doubleQuoted = false;
        }
      } else if (character === "'") {
        singleQuoted = true;
        result += character;
      } else if (character === '"') {
        doubleQuoted = true;
        result += character;
      } else if (character === '$') {
        const delimiter = this.readDollarQuoteDelimiter(expression, index);
        if (delimiter) {
          dollarQuote = delimiter;
          result += delimiter;
          index += delimiter.length - 1;
        } else {
          result += character;
        }
      } else if (character === ':' && expression[index + 1] === ':') {
        const match = expression
          .slice(index)
          .match(/^::\s*([a-z_][a-z0-9_]*(?:\s+[a-z_][a-z0-9_]*)?(?:\[\])?)/i);
        if (!match) {
          throw new Error(
            'Malformed PostgreSQL cast in CHECK constraint comparison.',
          );
        }
        const castType = match[1].replace(/\s+/g, ' ').toLowerCase();
        if (!allowed.has(castType)) {
          throw new Error(
            `Unsupported PostgreSQL cast in CHECK constraint comparison: ::${castType}.`,
          );
        }
        index += match[0].length - 1;
      } else {
        result += character;
      }
    }
    if (singleQuoted || doubleQuoted || dollarQuote) {
      throw new Error(
        'Cannot normalize casts in an unterminated quoted SQL expression.',
      );
    }
    return result;
  }

  private hasUnsupportedCastSyntax(expression: string): boolean {
    let singleQuoted = false;
    let doubleQuoted = false;
    let dollarQuote: string | null = null;

    for (let index = 0; index < expression.length; index += 1) {
      if (dollarQuote) {
        if (expression.startsWith(dollarQuote, index)) {
          index += dollarQuote.length - 1;
          dollarQuote = null;
        }
        continue;
      }
      const character = expression[index];
      if (singleQuoted) {
        if (character === '\\' && expression[index + 1] !== undefined) {
          index += 1;
        } else if (character === "'" && expression[index + 1] === "'") {
          index += 1;
        } else if (character === "'") {
          singleQuoted = false;
        }
      } else if (doubleQuoted) {
        if (character === '"' && expression[index + 1] === '"') {
          index += 1;
        } else if (character === '"') {
          doubleQuoted = false;
        }
      } else if (character === "'") {
        singleQuoted = true;
      } else if (character === '"') {
        doubleQuoted = true;
      } else if (character === '$') {
        const delimiter = this.readDollarQuoteDelimiter(expression, index);
        if (delimiter) {
          dollarQuote = delimiter;
          index += delimiter.length - 1;
        }
      } else if (
        (character === 'c' || character === 'C') &&
        /^cast\s*\(/i.test(expression.slice(index))
      ) {
        return true;
      }
    }
    return false;
  }

  private removeSqlComments(value: string): string {
    let result = '';
    let quote = false;
    let doubleQuote = false;
    let dollarQuote: string | null = null;
    let blockCommentDepth = 0;
    let lineComment = false;

    for (let index = 0; index < value.length; index += 1) {
      if (dollarQuote) {
        if (value.startsWith(dollarQuote, index)) {
          result += dollarQuote;
          index += dollarQuote.length - 1;
          dollarQuote = null;
        } else {
          result += value[index];
        }
        continue;
      }
      if (quote) {
        result += value[index];
        if (value[index] === '\\' && value[index + 1] !== undefined) {
          result += value[index + 1];
          index += 1;
        } else if (value[index] === "'" && value[index + 1] === "'") {
          result += value[index + 1];
          index += 1;
        } else if (value[index] === "'") {
          quote = false;
        }
        continue;
      }
      if (doubleQuote) {
        result += value[index];
        if (value[index] === '"' && value[index + 1] === '"') {
          result += value[index + 1];
          index += 1;
        } else if (value[index] === '"') {
          doubleQuote = false;
        }
        continue;
      }
      if (lineComment) {
        if (value[index] === '\n' || value[index] === '\r') {
          result += ' ';
          lineComment = false;
        }
        continue;
      }
      if (blockCommentDepth > 0) {
        if (value.startsWith('/*', index)) {
          blockCommentDepth += 1;
          index += 1;
        } else if (value.startsWith('*/', index)) {
          blockCommentDepth -= 1;
          index += 1;
          if (blockCommentDepth === 0) result += ' ';
        }
        continue;
      }
      if (value.startsWith('--', index)) {
        lineComment = true;
        index += 1;
      } else if (value.startsWith('/*', index)) {
        blockCommentDepth = 1;
        index += 1;
      } else if (value[index] === "'") {
        quote = true;
        result += value[index];
      } else if (value[index] === '"') {
        doubleQuote = true;
        result += value[index];
      } else if (value[index] === '$') {
        const delimiter = this.readDollarQuoteDelimiter(value, index);
        if (delimiter) {
          dollarQuote = delimiter;
          result += delimiter;
          index += delimiter.length - 1;
        } else {
          result += value[index];
        }
      } else {
        result += value[index];
      }
    }

    if (quote || doubleQuote || dollarQuote || blockCommentDepth > 0) {
      throw new Error(
        'Cannot compare a PostgreSQL CHECK expression with unterminated string, dollar quote, or comment syntax.',
      );
    }
    return result;
  }

  private readDollarQuoteDelimiter(
    value: string,
    index: number,
  ): string | null {
    const match = value.slice(index).match(/^\$(?:[a-z_][a-z0-9_]*)?\$/i);
    return match?.[0] ?? null;
  }

  private hasSingleOuterParentheses(value: string): boolean {
    let depth = 0;
    for (let index = 0; index < value.length; index += 1) {
      if (value[index] === '(') depth += 1;
      if (value[index] === ')') depth -= 1;
      if (depth === 0 && index < value.length - 1) return false;
    }
    return depth === 0;
  }

  private sameIdentifiers(left: string[], right: string[]): boolean {
    return (
      left.length === right.length &&
      left.every(
        (value, index) =>
          this.normalizeIdentifier(value) ===
          this.normalizeIdentifier(right[index]),
      )
    );
  }

  private normalizeIdentifier(value: string): string {
    return value.replace(/"/g, '').toLowerCase();
  }

  private foreignKeyMatches(
    foreignKey: TableForeignKey,
    referencedTableName: string,
    referencedColumnNames: string[],
  ): boolean {
    return (
      this.foreignKeyRelationshipMatches(
        foreignKey,
        referencedTableName,
        referencedColumnNames,
      ) && this.normalizeIdentifier(foreignKey.onDelete ?? '') === 'restrict'
    );
  }

  private foreignKeyRelationshipMatches(
    foreignKey: TableForeignKey,
    referencedTableName: string,
    referencedColumnNames: string[],
  ): boolean {
    return (
      this.normalizeIdentifier(foreignKey.referencedTableName) ===
        this.normalizeIdentifier(referencedTableName) &&
      this.sameIdentifiers(
        foreignKey.referencedColumnNames,
        referencedColumnNames,
      )
    );
  }
}
