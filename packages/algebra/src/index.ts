export interface ResourceTerm {
  readonly resource: string;
  readonly coefficient: number;
}

export interface ResourceExpression {
  readonly terms: readonly ResourceTerm[];
}

export interface RewriteRule {
  readonly id: string;
  readonly consumes: ResourceExpression;
  readonly produces: ResourceExpression;
}

export function expression(terms: Iterable<ResourceTerm>): ResourceExpression {
  const coefficients = new Map<string, number>();
  for (const term of terms) {
    if (!Number.isInteger(term.coefficient)) {
      throw new TypeError(`Resource coefficient for '${term.resource}' must be an integer.`);
    }
    coefficients.set(term.resource, (coefficients.get(term.resource) ?? 0) + term.coefficient);
  }

  return Object.freeze({
    terms: Object.freeze(
      [...coefficients]
        .filter(([, coefficient]) => coefficient !== 0)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([resource, coefficient]) => Object.freeze({ resource, coefficient })),
    ),
  });
}

export function add(...expressions: readonly ResourceExpression[]): ResourceExpression {
  return expression(expressions.flatMap(({ terms }) => terms));
}

export function negate(value: ResourceExpression): ResourceExpression {
  return expression(value.terms.map(({ resource, coefficient }) => ({ resource, coefficient: -coefficient })));
}

export function subtract(left: ResourceExpression, right: ResourceExpression): ResourceExpression {
  return add(left, negate(right));
}

export function netChange(rule: RewriteRule): ResourceExpression {
  return subtract(rule.produces, rule.consumes);
}
