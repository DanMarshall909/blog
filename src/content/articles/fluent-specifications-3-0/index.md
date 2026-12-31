---
title: "Fluent Specifications 3.0: Rules That Read Like the Sentence You Would Say"
author: Dan Marshall
date: "2026-12-31"
tags: ["C#", "dotnet", "specification-pattern", "source-generators", "open-source"]
description: "Fluent Specifications 3.0 writes negation as And.Not, names rules after their members, generates rule ID constants and stops recompiling rule lambdas."
---

[Fluent Specifications](https://fluent-specifications.danmarshall.dev) 3.0.0 is on NuGet, for all four packages. It is my C# implementation of the Specification Pattern: a business rule gets a name, composes into readable domain language, explains itself when it fails and reaches the database without leaking `IQueryable` into application code.

[2.0](/articles/fluent-specifications-2-0/) was about what a rule can do. 3.0 is about how a rule reads. It changes the words you write, not the results you get, and it fixes two things that were slower or more fragile than they should have been.

---

## The Thirty-Second Version

A rule is a named value in a catalog:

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

Compare that with the same catalog in 2.0 and three things have changed: `Spec.Define` is `Spec.For`, `AndNot` is `And.Not`, and the names `"Paid"`, `"Has delivery address"` and `"Can ship"` are gone from the definitions.

---

## What Is New in 3.0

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

## Upgrading

3.0.0 has the same requirements as 2.0.0: .NET 11, C# 15 and, for the EF Core package, EF Core 11. Upgrade all four packages together:

```bash
dotnet add package DanMarshall.FluentSpecifications --version 3.0.0
dotnet add package DanMarshall.FluentSpecifications.Repositories --version 3.0.0
dotnet add package DanMarshall.FluentSpecifications.EntityFrameworkCore --version 3.0.0
```

For most projects the upgrade is three replacements:

1. `AndNot` becomes `And.Not`, and `OrNot` becomes `Or.Not`.
2. `Spec.Define` becomes `Spec.For`.
3. `SearchField.Define` becomes `SearchField.For`.

Then three things to check:

- `Named` has a new signature. Source compiles unchanged, but an assembly built against 2.x must be recompiled.
- Code inside a catalog that refers to something else called `Ids` now sees the generated class. Qualify that reference.
- If your build treats warnings as errors, `FSPEC008` will stop it until rules in different catalogs have IDs of their own.

Deleting the names from your definitions is optional. Definitions that pass a name keep it.

The [migration guide](https://fluent-specifications.danmarshall.dev/docs/migrating/) has the complete table.

---

## Try It

```bash
dotnet add package DanMarshall.FluentSpecifications
```

The [documentation](https://fluent-specifications.danmarshall.dev) starts with a small example and works up to the EF Core guide. Every C# sample in it is extracted from compiled source in the repository, so the docs cannot drift quietly from the code. The source is on [GitHub](https://github.com/DanMarshall909/fluent-specifications), and issues are welcome.
