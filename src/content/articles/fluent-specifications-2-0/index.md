---
title: "Fluent Specifications 2.0: Rules That Explain Themselves and Respect Your Query Filters"
author: Dan Marshall
date: "2026-12-31"
tags: ["C#", "dotnet", "specification-pattern", "ef-core", "open-source"]
description: "Fluent Specifications 2.0 moves to .NET 11, ships repository and EF Core packages, guards global query filters and makes rule diagnostics serialisable."
---

> **Update:** [Fluent Specifications 3.0](/articles/fluent-specifications-3-0/) has since been released. The samples and install commands on this page have been updated to 3.0, which writes negation as `And.Not`. Everything else in this article still applies.

[Fluent Specifications](https://fluent-specifications.danmarshall.dev) 2.0.0 is on NuGet. It is my C# implementation of the Specification Pattern: business rules get a name, compose into readable domain language, explain themselves when they fail and reach the database without leaking `IQueryable` into application code.

This release moves the library to .NET 11, publishes the repository and EF Core packages for the first time, and tightens two areas where 1.x was weaker than I wanted: explanations that cross a process boundary, and global query filters.

---

## What the Specification Pattern Is

The Specification Pattern comes from Eric Evans and Martin Fowler, and it is one of the building blocks of Domain-Driven Design. The idea is small: take a business rule and make it an object.

A specification answers one question about a candidate — does this order, customer or invoice satisfy the rule? Because the rule is a value rather than a line of code buried in a method, you can name it, pass it around, combine it with other rules using `and`, `or` and `not`, and ask it to do more than return a Boolean.

---

## Why It Matters

Most systems state the same rule in several places. Take "this order can ship":

```csharp
// In a service
if (order.Paid && order.DeliveryAddress != null && !order.Suspended) { ... }

// In a query
var ready = db.Orders.Where(o => o.Paid && o.DeliveryAddress != null);

// In an API response
canShip = order.Paid && !order.Suspended
```

Three copies, and already they disagree. The query forgot suspension and the API forgot the address. Nobody decided that; the copies drifted, and nothing in the build noticed. This is how a customer ends up seeing a "Ship" button for an order the back end refuses.

A specification fixes that by giving the rule one home:

- **One definition.** The check in memory and the filter in the database come from the same rule, so they cannot disagree.
- **A name the business recognises.** `CanShip` reads the way a product owner says it. The conditions behind it can change without touching a single call site.
- **Composition.** Small rules build larger ones, so a new policy is usually a new combination rather than new logic.
- **Explanations.** A rule that is an object can say *which* part failed, not only that something did.
- **Testability.** A rule can be tested on its own, without a database or a controller around it.

The pattern has a reputation for ceremony — a class per rule, expression plumbing and repositories that hand back `IQueryable` and let the query logic leak out anyway. Fluent Specifications is my attempt to keep the benefits and remove that cost.

---

## The Thirty-Second Version

In Fluent Specifications, a rule is a named value in a catalog:

```csharp
[Expose]
public static Spec<Order> CanShip =>
    Paid
        .And(HasDeliveryAddress)
        .And.Not(Suspended)
        .Named(
            "order.can-ship",
            "Can ship",
            "The order is not ready to ship.");
```

A source generator turns the catalog into fluent connectors, so rules compose without lambdas or operator overloads:

```csharp
public static Spec<Order> ReadyToShip() =>
    CanShip.And.HighPriority.And.Not.Suspended;
```

The same generator can describe a filtered, sorted, paged search from the entity itself:

```csharp
var request = Order.Search
    .Matching.CanShip.And.HighPriority
    .Sorted.By.CreatedAt.Desc
    .Then.By.Id.Asc
    .Page(2).OfSize(50);
```

`Order` is the entity, not a `DbSet`. The search is a provider-neutral description, and a repository materialises it. One rule tree serves in-memory evaluation, diagnostics and SQL translation.

---

## What Is New in 2.0

| Area | Change |
| --- | --- |
| Platform | .NET 11, C# 15 and EF Core 11 only |
| Packages | Repositories, Expressions and EntityFrameworkCore published for the first time |
| EF Core | A query filter guard that refuses rules which bypass global filters |
| Diagnostics | Failed negations name the rule that matched |
| Diagnostics | `CheckResult` round-trips through `System.Text.Json` |
| Testing | `InMemoryReadRepository<T>` ships in the repository package |

The starter package, rule definitions, composition syntax, searches and the `IReadRepository<T>` contract are unchanged.

---

## Four Packages, One Version

In 1.x only the starter package was on NuGet. The repository contract and the EF Core adapter existed, but you had to build them from source. They were first published at 2.0.0. To install the current release:

```bash
dotnet add package DanMarshall.FluentSpecifications
dotnet add package DanMarshall.FluentSpecifications.Repositories --version 3.0.0
dotnet add package DanMarshall.FluentSpecifications.EntityFrameworkCore --version 3.0.0
```

- **`DanMarshall.FluentSpecifications`** — the rule tree, evaluation, diagnostics and the source generator. It still has zero third-party package dependencies.
- **`.Repositories`** — the read-only `IReadRepository<T>` contract, plus an in-memory implementation.
- **`.Expressions`** — parameter-rebound expression plans, for anyone writing their own provider.
- **`.EntityFrameworkCore`** — translation preflight, the query filter guard and `EntityFrameworkRepository<T>`.

The EF package brings the other three in as ordinary dependencies. Application code can depend on the interface alone:

```csharp
public interface IOrderRepository : IReadRepository<Order>
{
}
```

The EF implementation checks translation before it runs anything. An unsupported filter or sort produces a structured error before a `SELECT`, never silent client-side filtering.

---

## Global Query Filters Are Now Guarded

This is the change I care most about.

Global query filters are where tenant isolation and soft delete usually live. EF Core has a sharp edge here: one `IgnoreQueryFilters` call anywhere in a query removes the filters from the whole query. A rule can bring one in without showing it — through a helper method that returns a query, for example.

2.0 adds a guard that checks the query EF Core is about to compile, after EF Core has evaluated captured values and inlined captured queries. If the call is there, whatever route it took, the query is refused before its command runs. Registering it is one line:

```csharp
services.AddDbContext<TenantDbContext>(options => options
    .UseSqlite(connectionString)
    .UseSpecificationQueryFilterGuard());
```

If your model has query filters and the guard is missing, the repository refuses every rule with `ef-core-query-filter-guard-missing`. That is deliberate. A safety check that is easy to forget is not much of a safety check, so the secure path is the only path unless you opt out explicitly.

A refused rule is reported by its ID and its position in the tree:

```csharp
var exception = await Assert.ThrowsAsync<SpecificationTranslationException>(() =>
    repository.ListAsync(harmless.And(bypass)));

var error = Assert.Single(exception.Errors);
Assert.Equal(EntityFrameworkTranslationErrorCodes.QueryFilterBypass, error.Code);
Assert.Equal(BypassRuleId, error.RuleId);
Assert.Equal("$.right", error.NodePath);
Assert.Empty(database.Commands.Executed);
```

### What the Guard Does Not Promise

The guarantee is narrow: `IgnoreQueryFilters` in a rule or sort cannot remove a global filter from the query the repository runs. It is not a sandbox.

Code that a rule calls can still run its own commands while EF Core prepares the query. Raw SQL inside a subquery can still read hidden rows. A subquery that does not reference the row runs as its own command, which the guard does not check. The [EF Core guide](https://fluent-specifications.danmarshall.dev/docs/ef-core/#what-the-guard-does-not-cover) lists every gap I know about.

The short version: do not build rules from untrusted input. The guard protects you from an honest mistake in a helper, not from hostile code in your own process.

---

## Negations Name What Matched

In 1.x, a failed negation said only that some rule was expected not to match. That is not much use when you need to tell a user *why* their order was refused.

In 2.0, the failure names the rule:

```csharp
var rule = Paid.And.Not(Archived);

var result = rule.Check(new Order(Paid: true, Archived: true));

var negation = Assert.Single(result.Failures);
Assert.Equal(Spec.NegationRuleId, negation.RuleId);
var negated = Assert.Single(negation.Causes);
Assert.Equal(RuleFailureKind.Matched, negated.Kind);
Assert.Equal("order.archived", negated.RuleId);
Assert.Equal("Archived matched.", negated.Message);
```

A `Matched` cause carries the rule's ID, name, path and context, but not its failure message — that message describes the opposite outcome.

Chains of alternatives are also flatter. `a.Or.b.Or.c` now reports one group with three causes rather than nested pairs, which is how anyone reading the rule would describe it.

---

## Explanations That Cross a Process Boundary

A structured explanation is most useful when it can leave the process that produced it: an API returning the reasons to a front end, or a worker recording why it skipped a job. In 2.0, `CheckResult` round-trips through `System.Text.Json` with default options:

```csharp
var rule = Paid.Or(Broken).Named("order.settled", "Settled").And.Not(Archived);
var result = rule.Check(new Order(Archived: true));

var json = JsonSerializer.Serialize(result);
var restored = JsonSerializer.Deserialize<CheckResult>(json)!;

Assert.Equal(json, JsonSerializer.Serialize(restored));
```

A few decisions fell out of making that work properly:

- Enums serialise as names, such as `"Failed"` and `"Negation"`, so the JSON is readable and stable.
- An evaluation error carries `ExceptionType` and `ExceptionMessage` as text. The `Exception` object stays in the process that ran the check and is `null` after deserialisation.
- Malformed JSON is rejected. A missing member, an undefined enum value or an outcome that contradicts its contents throws rather than producing a result that lies.

One caution: `ExceptionMessage` can contain candidate values. Treat serialised results that contain errors as sensitive, or replace the message before sending them anywhere.

---

## An In-Memory Repository for Tests

The repository package ships `InMemoryReadRepository<T>`, which implements the whole contract over objects you already have:

```csharp
public static IReadRepository<Order> InMemoryOrders(IEnumerable<Order> orders) =>
    new InMemoryReadRepository<Order>(orders);
```

It is for fast tests and small data sets. It is not a database: it applies no query filters, compares with CLR semantics and sorts text with the invariant culture rather than a collation. A rule that passes in memory is not proof that it translates, so keep a provider-backed test for anything that matters.

---

## Upgrading

2.0.0 targets `net11.0` only. If you are on .NET 10, stay on 1.1.0 of the starter package — it is the last release for that runtime.

For most 1.x users the upgrade is small:

1. Move the project to .NET 11.
2. If you use EF Core with global query filters, add `UseSpecificationQueryFilterGuard()`.
3. Handle the new `RuleFailureKind.Matched` in any exhaustive switch.
4. Update anything that expects a failed negation to have no causes, or that reads the serialised enums as numbers.

The [migration guide](https://fluent-specifications.danmarshall.dev/docs/migrating/) has the complete table of breaking changes.

---

## Try It

```bash
dotnet add package DanMarshall.FluentSpecifications
```

The [documentation](https://fluent-specifications.danmarshall.dev) starts with a small example and works up to the EF Core guide. Every C# sample in it is extracted from compiled source in the repository, so the docs cannot drift quietly from the code. The source is on [GitHub](https://github.com/DanMarshall909/fluent-specifications), and issues are welcome.
