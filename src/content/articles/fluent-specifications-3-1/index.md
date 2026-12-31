---
title: "Fluent Specifications 3.1: Rules That Read Well, Explain Themselves and Respect Your Query Filters"
author: Dan Marshall
date: "2026-12-31"
tags: ["C#", "dotnet", "specification-pattern", "ef-core", "source-generators", "open-source"]
description: "Fluent Specifications 3 for .NET 10 and 11: And.Not syntax, inferred rule names, generated rule IDs, EF Core and repository packages and a query filter guard."
---

[Fluent Specifications](https://fluent-specifications.danmarshall.dev) 3 is on NuGet, for all four packages, and from 3.1.0 it runs on both .NET 10 and .NET 11. It is my C# implementation of the Specification Pattern: a business rule gets a name, composes into readable domain language, explains itself when it fails and reaches the database without leaking `IQueryable` into application code.

Two major versions arrived close together, so this article covers both. 2.0 was about what a rule can do: it moved the library to .NET 11, published the repository and EF Core packages, guarded global query filters and made explanations serialisable. 3.0 is about how a rule reads: it changes the words you write, not the results you get, and fixes two things that were slower or more fragile than they should have been. 3.1 followed the same day and brings .NET 10 back.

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
[SpecificationSet<Order>(GenerateSearch = true)]
public static partial class OrderRules
{
    public static Spec<Order> Paid =>
        Spec.For<Order>("order.paid", order => order.Paid);

    public static Spec<Order> HasDeliveryAddress =>
        Spec.For<Order>(
            "order.has-delivery-address",
            order => order.HasDeliveryAddress);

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

## What Is New

### In 3.1

| Area | Change |
| --- | --- |
| Platform | Every package ships a .NET 10 build alongside the .NET 11 one |
| EF Core | EF Core 10 on .NET 10, EF Core 11 on .NET 11 |
| Language | Needs C# 14 or later, rather than C# 15 |

The public API is the same on both runtimes, and the same as in 3.0.

### In 3.0

| Area | Change |
| --- | --- |
| Syntax | Negation is written `And.Not` and `Or.Not` |
| Syntax | `Spec.Define` and `SearchField.Define` are renamed `For` |
| Definitions | A rule is named after the member that declares it |
| Generator | Each catalog gets constants for its rule IDs |
| Generator | A warning when two catalogs declare the same rule ID |
| Performance | A rule read from its catalog is no longer compiled on every access |
| Robustness | Very long chains no longer overflow the stack |

Rule IDs, failure shapes, node paths, translation error codes and serialised results are the same as in 2.0. Nothing you have stored or sent to a client changes.

### In 2.0

| Area | Change |
| --- | --- |
| Platform | .NET 11, C# 15 and EF Core 11 only, until 3.1 |
| Packages | Repositories, Expressions and EntityFrameworkCore published for the first time |
| EF Core | A query filter guard that refuses rules which bypass global filters |
| Diagnostics | Failed negations name the rule that matched |
| Diagnostics | `CheckResult` round-trips through `System.Text.Json` |
| Testing | `InMemoryReadRepository<T>` ships in the repository package |

Searches and the `IReadRepository<T>` contract were unchanged from 1.x.

---

## Negation Reads as Separate Words

In 2.0 a negated rule was joined with `AndNot` or `OrNot`:

```csharp
// 2.0
CanShip.And.HighPriority.AndNot.Suspended
```

`AndNot` is one unfamiliar word in the middle of a sentence. In 3.0 `Not` is a member of the connector, so the chain keeps `And`, `Or` and `Not` apart:

```csharp
// 3.0
CanShip.And.HighPriority.And.Not.Suspended
```

Both forms work the same way — with a generated rule name, or with any specification in parentheses:

```csharp
var rule = Paid.And.Not(Archived);
```

The rule tree underneath is identical, so rendering, diagnostics and SQL translation are too. A search composes the same way: `Order.Search.Matching.CanShip.And.Not.Suspended`.

---

## `Spec.For`, Not `Spec.Define`

`Define` was the only verb among the factories. `For` reads as a phrase with its type argument — a spec for `Order` — in the same style as the rest of the chain:

```csharp
Spec.For<Order>("order.paid", order => order.Paid);
```

`SearchField.Define` becomes `SearchField.For` for the same reason. The arguments have not changed, so this is a find-and-replace.

---

## Rules Are Named After Their Members

A 2.0 definition repeated itself. A property called `Paid` passed the name `"Paid"`, and a property called `HasDeliveryAddress` passed `"Has delivery address"`.

In 3.0 the name is optional. Without one, a rule takes the name of the property or method that declares it, written as a sentence:

| Member | Name |
| --- | --- |
| `Paid` | Paid |
| `HasDeliveryAddress` | Has delivery address |
| `IsVIPCustomer` | Is VIP customer |
| `PaidWithin30Days` | Paid within 30 days |

`Named` does the same for a composite, so `CanShip` above is named "Can ship" without saying so.

The ID stays explicit, on purpose. A name is for people and can follow a rename. An ID is what logs, client mappings and tests depend on, so renaming a member must never change it.

When the name should say something else, pass it after the ID as before:

```csharp
public static Spec<Order> CustomerReferenceIsNot(string blockedReference) =>
    Spec.For<Order>(
        "order.customer-reference-is-not",
        "Customer reference is not blocked",
        order => order.CustomerReference != blockedReference);
```

---

## Rule IDs Without the Strings

An ID used to be written in the definition and then again wherever a test, a log filter or a front-end mapping referred to it. The generator now adds an `Ids` class to each catalog:

```csharp
Assert.Equal(OrderRules.Ids.Paid, failure.RuleId);
```

They are constants, so they work in attributes and `switch` cases as well. A rule gets one when its member returns a `Spec.For` or `Named` call whose ID the compiler can evaluate. A catalog that already declares its own `Ids` member is left alone.

The generator also checks the other direction. If two catalogs in a project declare the same ID, it warns with `FSPEC008` at both declarations and names the other rule. The first build with that check found a duplicate in my own examples.

---

## Reading a Rule No Longer Recompiles It

This one is not visible in the syntax, but it is the change I would upgrade for.

A rule property builds a new expression tree every time it is read, and each new rule compiled its own. The generated connectors cached their rules, so `Paid.And.HighPriority` was fine. A rule read directly was not:

```csharp
if (OrderRules.Paid.Matches(order)) { ... }
```

In 2.0 that line compiled a lambda on every call — about 138 µs on my machine, almost all of it compilation. In a loop over ten thousand orders that is more than a second spent compiling the same lambda.

3.0 compiles a predicate once per *shape*. Two predicates have the same shape when they differ only in the objects they hold, such as the value a parameterised rule captured. The compiled form is shared and each rule hands it its own values. The same line now takes about 3 µs, which is the cost of building the expression tree itself.

Parameterised rules benefit as well. `WorthAtLeast(100)` and `WorthAtLeast(200)` share one compiled form and still compare against their own amounts. A captured variable is still read when the rule is evaluated, exactly as a closure would behave.

---

## Long Chains No Longer Overflow the Stack

`Matches` and `Check` used to call themselves once per node. That is fine for a rule a person writes by hand. It is not fine for a rule built from data:

```csharp
var all = Spec.AllOf(rulesFromConfiguration);
```

Ten thousand rules worked. A hundred thousand overflowed the stack, and a stack overflow in .NET takes the process with it — there is no exception to catch.

Both now walk the tree with their own stack, so depth is limited by memory. `Matches` still allocates nothing for ordinary rules, and a chain of ten evaluates about 30% faster than it did with the recursive walk.

Two honest limits remain. Rendering a rule with `ToString()` and walking it with a visitor still recurse, so a chain that deep can be evaluated but not yet printed. And a diagnostic `Check` in which thousands of rules fail at once builds a node path for each failure, which gets expensive long before it gets dangerous.

---

## Four Packages, One Version

In 1.x only the starter package was on NuGet. The repository contract and the EF Core adapter existed, but you had to build them from source. Since 2.0 all four are published, at one version:

```bash
dotnet add package DanMarshall.FluentSpecifications --version 3.1.0
dotnet add package DanMarshall.FluentSpecifications.Repositories --version 3.1.0
dotnet add package DanMarshall.FluentSpecifications.EntityFrameworkCore --version 3.1.0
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

Of everything in 2.0, this is the change I care most about.

Global query filters are where tenant isolation and soft delete usually live. EF Core has a sharp edge here: one `IgnoreQueryFilters` call anywhere in a query removes the filters from the whole query. A rule can bring one in without showing it — through a helper method that returns a query, for example.

Since 2.0 there is a guard that checks the query EF Core is about to compile, after EF Core has evaluated captured values and inlined captured queries. If the call is there, whatever route it took, the query is refused before its command runs. Registering it is one line:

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

Since 2.0, the failure names the rule:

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

A structured explanation is most useful when it can leave the process that produced it: an API returning the reasons to a front end, or a worker recording why it skipped a job. Since 2.0, `CheckResult` round-trips through `System.Text.Json` with default options:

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

### From 2.x

Go straight to 3.1.0. A project already on .NET 11 needs nothing new: the EF Core package still uses EF Core 11 there. Upgrade every package you reference together.

For most projects the upgrade is three replacements:

1. `AndNot` becomes `And.Not`, and `OrNot` becomes `Or.Not`.
2. `Spec.Define` becomes `Spec.For`.
3. `SearchField.Define` becomes `SearchField.For`.

Then three things to check:

- `Named` has a new signature. Source compiles unchanged, but an assembly built against 2.x must be recompiled.
- Code inside a catalog that refers to something else called `Ids` now sees the generated class. Qualify that reference.
- If your build treats warnings as errors, `FSPEC008` will stop it until rules in different catalogs have IDs of their own.

Deleting the names from your definitions is optional. Definitions that pass a name keep it.

### From 1.x

If you are on .NET 10, move from 1.1.0 to 3.1.0 or later. Versions 2.0.0 to 3.0.1 target `net11.0` only, so skip them. The EF Core package needs EF Core 10 on .NET 10 and EF Core 11 on .NET 11.

For most 1.x users the rest is small:

1. Check that the project builds with C# 14 or later, the default on .NET 10 and .NET 11.
2. If you use EF Core with global query filters, add `UseSpecificationQueryFilterGuard()`.
3. Handle the new `RuleFailureKind.Matched` in any exhaustive switch.
4. Update anything that expects a failed negation to have no causes, or that reads the serialised enums as numbers.

Then apply the 2.x steps above.

The [migration guide](https://fluent-specifications.danmarshall.dev/docs/migrating/) has the complete table of breaking changes for both versions.

---

## Try It

```bash
dotnet add package DanMarshall.FluentSpecifications
```

The [documentation](https://fluent-specifications.danmarshall.dev) starts with a small example and works up to the EF Core guide. Every C# sample in it is extracted from compiled source in the repository, so the docs cannot drift quietly from the code. The source is on [GitHub](https://github.com/DanMarshall909/fluent-specifications), and issues are welcome.
