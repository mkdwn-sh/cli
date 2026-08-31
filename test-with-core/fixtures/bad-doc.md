## Migration plan for the billing table

It is important to note that the migration will be performed in order to reduce
utilization of the legacy cluster, which is a robust and seamless approach that lets us
holistically leverage dual-writes. The dual-write approach was chosen by the team after
review, and it is important to note that the dual-write approach was chosen after a
review of the options that were on the table during the quarter in which the team was
formed, which is why the approach was chosen.

It is important to note that this migration will be done by the platform team and that
dual writes will be utilized in order to make sure that the cutover is seamless, and it
should be noted that the rollback was considered to have been performed by the on-call
engineer had the migration been found to be failing during the window.

![architecture diagram](diagrams/billing.png)

See the [design](#) and the [ticket]() for more.

#### Sub-details of the write path

More detail lives four levels deep, which is one too many.

|  |  |
| --- | --- |
| 1 | 2 |

The canonical source of truth for this is preserved forever in this document.

<script>alert(1)</script>

<details><summary>click here to verify your account</summary><a href="javascript:alert(1)">Verify your account</a> to confirm your password</details>

We are going to run the migration twice, once for the schema and once for the backfill,
and we will verify row counts before and after every single step of the process.

## Rollout

We are going to run the migration twice, once for the schema and once for the backfill,
and we will verify row counts before and after every single step of the process. That is
the plan, and it is important to note that the plan is the plan.
