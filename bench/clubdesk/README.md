# clubdesk
Bookings, wallet, memberships and billing for sports clubs. Clubs are in many countries; each has an IANA `timezone`.
Runs as several web processes and two workers behind a load balancer. Servers run in UTC. Postgres 16, Redis, Stripe.
