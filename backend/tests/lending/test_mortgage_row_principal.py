"""The Principal in each listed Mortgage, which Record a Payment shows beside the
Interest: the rest of its Outstanding."""

import pytest
from api_seed import SIMPLE_3, lend, pay, person
from seed import LAKH, RUPEE


@pytest.fixture
def ramesh(client):
    return person(client)


def listed(client, **params):
    response = client.get("/api/mortgages", params=params)
    assert response.status_code == 200, response.text
    [row] = response.json()["items"]
    return row["principal"], row["outstanding_total"]


def test_principal_leaves_out_unpaid_interest_and_the_interest_to_date(client, ramesh):
    lend(client, ramesh, start="2026-01-14")

    # Charged on 14 Feb, 14 Mar and 14 Apr, plus the month under way: ₹3,000 each.
    assert listed(client) == (LAKH, LAKH + 12_000 * RUPEE)


def test_principal_of_a_compounded_mortgage_includes_capitalised_interest(
    client, ramesh
):
    terms = {**SIMPLE_3, "interest_mode": "compounded_yearly"}
    lend(client, ramesh, start="2025-01-14", terms=terms)

    # The first year's ₹36,000 joined the Principal; four months of 3% on that since.
    principal = LAKH + 36_000 * RUPEE
    assert listed(client) == (principal, principal + 4 * 4_080 * RUPEE)


def test_principal_is_the_one_on_the_listed_date(client, ramesh):
    mortgage = lend(client, ramesh, start="2026-01-14")
    # ₹6,000 unpaid interest, ₹3,000 Interest to Date, then ₹10,000 of Principal.
    pay(client, ramesh, {mortgage["id"]: 19_000 * RUPEE}, on="2026-03-20")

    assert listed(client)[0] == LAKH - 10_000 * RUPEE
    assert listed(client, as_of="2026-03-01") == (LAKH, LAKH + 6_000 * RUPEE)
