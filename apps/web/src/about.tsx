export function About() {
  return (
    <main className="about-page">
      <h1>Fixed-rate lending on Morpho Midnight</h1>
      <p>
        A 90-day loan should run for 90 days, even if it takes a week to find a
        borrower. This order book lets lenders and borrowers agree on a fixed
        rate and a duration. The clock starts when the trade settles onchain.
      </p>

      <section>
        <h2>One quote, two maturity dates</h2>
        <p>
          Suppose you offer to lend 1,000 USDC for 90 days at 8% APR. One
          borrower takes 600 USDC today. Another takes the remaining 400 USDC
          tomorrow. Each borrower gets the full 90 days, so the loans mature a
          day apart.
        </p>
        <p>
          Both fills count toward the same 1,000 USDC limit. If you cancel after
          the first fill, the 600 USDC loan stays in place and the remaining 400
          USDC is no longer on offer.
        </p>
      </section>

      <section>
        <h2>Reading the loan terms</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Tenor</strong> is the length of each loan. On Base you can
            choose 30, 90 or 180 days.
          </li>
          <li>
            <strong>APR</strong> is the annualized rate. At 8% APR, a 30-day
            loan of 100 USDC has about 0.66 USDC in interest due at maturity
            before fees.
          </li>
          <li>
            <strong>Quote expiry</strong> is the deadline for accepting an
            offer. <strong>Maturity</strong> is when a particular loan is due.
          </li>
        </ul>
      </section>

      <section>
        <h2>Placing an order</h2>
        <p>
          A market order takes an available quote. A limit order lets you sign
          an offer with the lowest rate you’ll accept as a lender or the highest
          rate you’ll pay as a borrower. Someone must submit a transaction to
          fill it.
        </p>
        <p>
          When you fund a lend limit order from your wallet, the app first
          deposits your USDC into Morpho Blue. It can earn a variable rate there
          until a fill moves funds into a fixed-rate Midnight loan. Cancelling
          the quote alone leaves unused funds in Blue.
        </p>
      </section>

      <section>
        <h2>Repayment and liquidation</h2>
        <p>
          Borrowers post collateral and must repay by maturity. If the
          collateral value falls too far, the position can be liquidated early.
          After maturity, any unpaid debt can be liquidated even if the
          collateral still covers it.
        </p>
        <p>
          Lenders redeem from the liquidity available in each maturity market.
          Reaching the due date doesn’t automatically return funds. You can
          track each loan and manage repayments or redemptions in Portfolio.
        </p>
      </section>

      <section id="terms">
        <h2>Terms of use</h2>
        <p>
          <strong>
            The TermProduct contract on Base is unaudited and uses real funds.
          </strong>{" "}
          You use this interface at your own risk. Contract bugs, inaccurate
          prices, limited liquidity or bad debt can cause losses. Rates and
          balances shown here may change before execution. This interface offers
          no financial advice or guarantee of repayment.
        </p>
        <p>
          You’re responsible for the transactions and messages you sign. Check
          the network, amounts, approvals and deadlines in your wallet. Product
          authorization persists across orders. Disconnecting your wallet leaves
          approvals and signed quotes in place.
        </p>
      </section>

      <a
        href="https://docs.morpho.org/learn/concepts/midnight/"
        target="_blank"
        rel="noreferrer"
      >
        Read the Morpho Midnight documentation
      </a>
    </main>
  );
}
