---
title: "Introducing Fluent Specifications: Business Rules for .NET Without the Ceremony"
author: Dan Marshall
date: "2026-12-31"
tags: ["C#", "dotnet", "specification-pattern", "ef-core", "source-generators", "open-source"]
description: "Fluent Specifications brings the Specification Pattern to .NET without the boilerplate: named rules that compose, explain failures and translate to EF Core."
---

I'd like to introduce [Fluent Specifications](https://fluent-specifications.danmarshall.dev), a C# library for the Specification Pattern. It is on NuGet today for .NET 10 and .NET 11.

The idea is simple. A business rule gets a name, composes with other rules into sentences that read like the domain, explains itself when it fails and runs against the database without leaking `IQueryable` into your application code. And it does that without a class per rule, a hand-rolled expression visitor or a base class to inherit.

---

## What the Specification Pattern Is

The Specification Pattern comes from Eric Evans and Martin Fowler, and it is one of the building blocks of Domain-Driven Design. The idea is small: take a business rule and make it an object.

A specification answers one question about a candidate — does this order, customer or invoice satisfy the rule? Because the rule is a value rather than a line of code buried in a method, you can name it, pass it around, combine it with other rules using `and`, `or` and `not`, and ask it to do more than return a Boolean.

---

## Why It Matters

Most systems state the same rule in several places. Take "this order can ship":

```csharp
// In a service
if (order.Paid && order.HasDeliveryAddress && !order.Suspended) { ... }

// In a query
var ready = db.Orders.Where(o => o.Paid && o.HasDeliveryAddress);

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

---

## Why People Give Up On It

If the pattern is that useful, why isn't every codebase full of specifications? Because the usual way to write them is a lot of work for very little code.

A typical implementation starts with an abstract base class, a subclass for each combinator and an expression visitor so that two lambdas can share a parameter when they are joined:

```csharp
public abstract class Specification<T>
{
    public abstract Expression<Func<T, bool>> ToExpression();

    public bool IsSatisfiedBy(T candidate) =>
        ToExpression().Compile()(candidate);

    public Specification<T> And(Specification<T> other) =>
        new AndSpecification<T>(this, other);

    public Specification<T> Not() =>
        new NotSpecification<T>(this);
}

public sealed class AndSpecification<T>(
    Specification<T> left,
    Specification<T> right) : Specification<T>
{
    public override Expression<Func<T, bool>> ToExpression()
    {
        // Rebind right's parameter onto left's with an ExpressionVisitor,
        // then build Expression.AndAlso and a new lambda...
    }
}
```

Then every rule is its own class:

```csharp
public sealed class PaidSpecification : Specification<Order>
{
    public override Expression<Func<Order, bool>> ToExpression() =>
        order => order.Paid;
}

public sealed class HasDeliveryAddressSpecification : Specification<Order> { ... }
public sealed class SuspendedSpecification : Specification<Order> { ... }
```

And using them reads like plumbing rather than a rule:

```csharp
var canShip = new PaidSpecification()
    .And(new HasDeliveryAddressSpecification())
    .And(new SuspendedSpecification().Not());
```

After all that, the rule still can't tell you *why* an order can't ship — `IsSatisfiedBy` returns `false` and nothing else. It recompiles its expression every time you call it. And the repository that consumes it often hands back `IQueryable`, so the query logic leaks out into the calling code anyway.

That is the reputation the pattern has: ceremony. Fluent Specifications keeps the benefits and removes the cost.

---

## The Fluent Specifications Version

In Fluent Specifications, a rule is a named value in a catalog, not a class:

```csharp
[SpecificationSet<Order>(GenerateSearch = true)]
public static partial class OrderRules
{
    public static Spec<Order> Paid =>
        Spec.For<Order>("order.paid", order => order.Paid);

    public static Spec<Order> HasDeliveryAddress =>
        Spec.For<Order>(
            "order.has-delivery-address",
            order => order.HasDeliveryAddress);

    public static Spec<Order> HighPriority =>
        Spec.For<Order>("order.high-priority", order => order.HighPriority);

    public static Spec<Order> Suspended =>
        Spec.For<Order>("order.suspended", order => order.Suspended);

    [Expose]
    public static Spec<Order> CanShip =>
        Paid
            .And(HasDeliveryAddress)
            .And.Not(Suspended)
            .Named(
                "order.can-ship",
                failure: "The order is not ready to ship.");
}
```

Each rule is one line. There is no base class, no visitor and no combinator to write. Rules take the name of the member that declares them, written as a sentence, so `HasDeliveryAddress` is "Has delivery address" without saying so. The ID stays explicit, because logs, client mappings and tests depend on it and a rename must never change it.

A source generator turns the catalog into fluent connectors, so rules compose without lambdas or operator overloads:

```csharp
public static Spec<Order> Expedited() =>
    CanShip.And.HighPriority;

public static Spec<Order> NeedsAttention() =>
    Paid.And.HighPriority.And.Not.Suspended;
```

It reads the way you would say it out loud. The generator also gives each catalog an `Ids` class of constants, so tests and log filters never repeat a rule ID as a string:

```csharp
Assert.Equal(OrderRules.Ids.Paid, failure.RuleId);
```

And if two catalogs declare the same ID, the build warns at both declarations.

---

## Rules That Explain Themselves

`Matches` answers yes or no. `Check` says why:

```csharp
var result = CanShip.Check(new Order { Paid = true, Suspended = true });
```

The result is a structured tree of failures: which rule failed, where in the tree it sits, and its message. A failed negation names the rule that matched — "Suspended matched." — rather than only reporting that something was expected not to. That is what you need to tell a user *why* their order was refused.

`CheckResult` round-trips through `System.Text.Json` with default options, so an API can return the reasons to a front end, or a worker can record why it skipped a job.

Evaluation is cheap too. A predicate is compiled once per shape and shared, so reading a rule from its catalog and calling `Matches` costs microseconds rather than a fresh compilation each time.

---

## Searches Without `IQueryable`

The same generator can describe a filtered, sorted, paged search from the entity itself:

```csharp
var request = Order.Search
    .Matching.CanShip.And.HighPriority
    .Sorted.By.CreatedAt.Desc
    .Then.By.Id.Asc
    .Page(2).OfSize(50);
```

`Order` is the entity, not a `DbSet`. The search is a provider-neutral description, and a repository materialises it. Application code depends on a read-only interface and never sees a query:

```csharp
public interface IOrderRepository : IReadRepository<Order>
{
}
```

One rule tree serves in-memory evaluation, diagnostics and SQL translation.

---

## EF Core, Safely

The EF Core package provides `EntityFrameworkRepository<T>`, and it checks translation before it runs anything. An unsupported filter or sort produces a structured error naming the rule before a `SELECT` is sent — never silent client-side filtering.

It also guards global query filters, which is where tenant isolation and soft delete usually live. In EF Core, one `IgnoreQueryFilters` call anywhere in a query removes the filters from the whole query, and a rule can bring one in without showing it, through a helper that returns a query. The guard inspects the query EF Core is about to compile and refuses it if the call is there, whatever route it took:

```csharp
services.AddDbContext<TenantDbContext>(options => options
    .UseSqlite(connectionString)
    .UseSpecificationQueryFilterGuard());
```

If your model has query filters and the guard is missing, the repository refuses every rule. A safety check that is easy to forget is not much of a safety check, so the secure path is the default.

The guarantee is deliberately narrow — it protects you from an honest mistake in a helper, not from hostile code in your own process. The [EF Core guide](https://fluent-specifications.danmarshall.dev/docs/ef-core/#what-the-guard-does-not-cover) lists every gap I know about.

For tests, the repository package ships `InMemoryReadRepository<T>`, which implements the whole contract over objects you already have.

---

## The Packages

- **`DanMarshall.FluentSpecifications`** — the rule tree, evaluation, diagnostics and the source generator, with zero third-party dependencies.
- **`DanMarshall.FluentSpecifications.Repositories`** — the read-only `IReadRepository<T>` contract and an in-memory implementation.
- **`DanMarshall.FluentSpecifications.Expressions`** — parameter-rebound expression plans, for anyone writing their own provider.
- **`DanMarshall.FluentSpecifications.EntityFrameworkCore`** — translation preflight, the query filter guard and `EntityFrameworkRepository<T>`. It uses EF Core 10 on .NET 10 and EF Core 11 on .NET 11, and brings the other packages in as dependencies.

---

## Try It

```bash
dotnet add package DanMarshall.FluentSpecifications
```

The [documentation](https://fluent-specifications.danmarshall.dev) starts with a small example and works up to the EF Core guide. Every C# sample in it is extracted from compiled source in the repository, so the docs cannot drift quietly from the code. The source is on [GitHub](https://github.com/DanMarshall909/fluent-specifications), and issues are welcome.
