export interface Article {
  id: string;
  title: string;
  excerpt: string;
  date: string;
  readTime: string;
  category: 'article' | 'podcast';
  url?: string; // For external links (podcasts)
  content?: string; // For articles with individual pages
}

export const mediaItems: Article[] = [
  {
    id: 'dont-put-the-answer-in-the-title',
    title: "Don't Put the Answer in the Title",
    excerpt: 'We took the salary figure out of the page titles on half our salary pages. Their click rate nearly doubled. What that says about winning clicks when search results answer for you.',
    date: '2026-12-10',
    readTime: '6 min read',
    category: 'article',
    content: `# Don't Put the Answer in the Title

Search results increasingly answer the question themselves. Google pulls a number into a snippet, an AI summary sums up three pages in a paragraph, and the searcher never needs to visit any of them. If your page exists to answer a factual question, that is a real problem: the better your answer, the easier it is to lift.

I ran into this on [JobCrawls](https://www.jobcrawls.com), the Finnish job search I build. We have a salary page for about a thousand jobs, such as [what a nurse earns in Finland](https://www.jobcrawls.com/fi/palkka/sairaanhoitaja). They rank on Google's first page for many "X palkka" ("X salary") searches, usually around position 9. Almost nobody clicked them.

So we ran a test. The result was clear, and it went against what I expected.

## The obvious idea that didn't work

In October we put the median salary straight into the page title: "Sairaanhoitaja palkka 2026: mediaani 3 850 €/kk" (nurse salary 2026: median €3,850 a month). The logic seemed sound. A concrete number shows the searcher that this page has the answer, so they click it.

They didn't. Before the figure, the salary pages got 0.36% of their impressions as clicks. With it, about 0.28%. The rest of our site gets 1.0% to 1.5% at the same positions.

Then I noticed a competitor ranking above us with a title like "Palkka: Lähihoitaja (2026)". It says the page has the number and doesn't show it. That suggested the opposite story: **the number in the title answers the question, and the searcher leaves happy without clicking.**

## The test

Google shows one title per page, so you can't split visitors the way a normal A/B test does. You have to split pages. We took every Finnish salary page and assigned each one to a group by a hash of its URL. The groups stayed fixed for the whole test:

- **With the figure (control):** "Hammashoitaja palkka 2026: mediaani 2 990 €/kk"
- **Without the figure:** "Hammashoitaja palkka 2026"

Only the title changed. The meta description, the page and the structured data were identical, and the description still stated the median in both groups.

Two things made this harder than it sounds.

**The groups were not equal to begin with.** Splitting pages means the two halves hold different jobs with different demand. Before the test, the "with figure" half already had the higher click rate (0.26% against 0.17%), mostly because more of its pages ranked in positions 4 to 6. Comparing the halves head to head afterwards would have credited the figure with a difference that was there all along. So we compared each half with its own past instead, and looked at the difference between those two changes (a difference-in-differences).

**Google takes time to notice a new title.** It only shows the new title after it recrawls the page. We checked 60 pages with Google's URL Inspection tool four days in. The busiest pages had mostly been recrawled within about two days, but quiet ones took up to a month. We skipped the first week of data and wrote the whole analysis plan down before any results came in, so we couldn't tune it to the answer.

## The result

Over the 21-day test window, against the 28 days before it (Google Search Console data):

- **Pages that lost the figure** went from 0.17% to 0.31% click rate.
- **Pages that kept it** went from 0.26% to 0.25%.

That is a gain of 0.15 percentage points for dropping the figure. Clicks cluster on a few pages, so we put an interval on it by resampling pages 10,000 times. The 95% interval was +0.04 to +0.27 points, which doesn't include zero. Neither group moved in the rankings any differently from the other, so this is a click rate effect, not a ranking effect. It held when we kept only pages that had data in both periods. A week later, with 28 days of data, the gap was the same size.

In plain terms, the page that held back the number got clicked noticeably more often from the same position.

One more lesson, against myself: when I first looked at the numbers again a week later, I compared the two halves head to head and called the result "borderline". That is exactly the comparison the plan ruled out. Write the plan down, then follow it.

## What this says about winning clicks when results answer for you

We now use the shorter title on every salary page, in all three languages. Here is what I take from it, beyond salary pages.

**1. Your title is a promise, not the delivery.** If the title answers the question completely, you've written the search result's job, not yours. Tell the searcher that the answer is on your page and that it is current ("2026"), and leave the reason to click intact.

**2. Give people what a summary can't carry.** A single median fits in a sentence, so a snippet or an AI summary can lift it. The spread from junior to senior pay, pay by city, take-home pay after tax and the open jobs paying it can't be squeezed into a line. That's the part worth a visit, and it's what the page should lead with once people arrive.

**3. Being cited isn't the same as being visited.** AI summaries reward pages that state facts clearly, and that's worth doing: a cited source builds trust and earns links. But the fact that gets quoted is the fact nobody needs to click for. Expect pure fact pages to earn fewer clicks over time, and build the page around the parts that need the visit.

**4. Test on your own pages, and test properly.** A page-level test needs:
- page groups that stay fixed for the whole test
- a comparison with each group's own past, not with the other group
- enough time for the search engine to recrawl
- an interval that accounts for clicks clustering on a few pages

Our first idea sounded right, and the data said the opposite.

**5. Small rates, real stakes.** A 0.15 point change looks tiny. On pages that get roughly 85,000 Google impressions a month between them, it adds up to more than a hundred extra visits a month. It cost only a title change.

Our salary pages still trail the rest of the site at the same positions, so this is one step, not the fix. The next title test is already planned.

If you're running a marketplace or a content site and want a second pair of eyes on this kind of question, I do this through my [consulting](/consulting) work.`,
  },
  {
    id: 'ontario-city-problem',
    title: 'Ontario\'s City Problem',
    excerpt: 'Exploring the challenges facing urban development in Ontario and potential solutions for sustainable growth.',
    date: '2024-01-15',
    readTime: '8 min read',
    category: 'article',
    content: `# Ontario's City Problem

Ontario is facing a housing crisis. An infrastructure crisis. A traffic crisis. An urban sprawl crisis. The Greater Toronto Area (GTA) certainly best exemplifies these issues, but it exists to some extent in all major urban centers. Although, one should not discount the amazing growth of these distinctly North American urban conglomerates, almost doubling in size in the last 30 years in the case of the GTA, the issues they face now will limit their growth if not properly checked.

With the rapid growth of cities in Ontario and Canada as a whole via urbanization there has been a matched drive to increase the housing supply. In the case of places like the GTA this has been accomplished largely through the use of cheap, large, wooden-frame, individual or low-occupant houses of similar shape and appearance on relatively small plots. Although the kilometres of identical housing could definitely lead one to insist the Canadian solution to housing is an individualistic, North American take on Soviet housing schemes, a solution that solves the problem is a valid solution nonetheless. Nor could one complain about the choice of construction materials. Afterall, wood is a readily available resource in the region and is far and away the most cost-effective and environmentally friendly building material one could choose. Instead the problem lies with the side-effects of this viable, but decidedly Band-aid solution to the housing problem.

The region that best exemplifies the issues is the GTA. No one can doubt that GTA traffic is horrible. Toronto ranks at a healthy number 6 for worst cities in the world for commuters. This ranking is made worse by the fact that it's not even accompanied by the likes of cities such as Los Angeles or New York like one might expect, but rather decidedly less wealthy cities of the likes of Rio De Janeiro, Bogota, and Istanbul whose issues might more easily attributed to their lack of wealth or stability to solve the problem, rather than planning mismanagement alone. The GTA has no such excuses.

Although these issues may be relatively new to the GTA and Canada, having such small populations in the past, they're definitely not foreign on a global scale.

## Traffic

The discussion must take a necessary detour from housing to traffic. This is because the two are inextricably linked. One cannot address housing without first addressing the infrastructure to support it and the traffic that results otherwise. The flow of people is critical to any good housing solution and must begin here. If traffic was not a concern, the solution to any housing crisis, particularly in a country with as much space as Canada, becomes obvious: build more houses on more land. But, this is not the case as can be seen and this solution as currently approached simply increases commute times and traffic.

**TL;DR:** More cars on the road causes more traffic, regardless of road width.

Applying this logic to the GTA means starting with more, better, public transport. People often like to suggest that the public doesn't like public transport. Why would they? It's inconvenient. It can take 90 minutes to get from Etobicoke to Union Station without ever leaving one road: Lake Shore Boulevard. It takes on average 32% longer to commute by public transport as by car, and that's even with Toronto's horrible traffic. But, that's because the infrastructure is not up-to-par. Why during the day must one change trams on a direct route to Union Station? Why is a city with 600 000 people, Brampton, whose population is dependent on the Toronto core for employment and exists essentially as a suburb of the city, only running a couple trains a day to Union Station? Why is it so difficult to get from any given home to a GO station? If people need to maintain a car to just use public transport it's hardly desirable to use public transport.

## Housing

The issues with housing then are quite apparent. There's not enough places to live for the amount of people who want or need to live in a given place. The laws of supply and demand then dictate that housing must be expensive. Housing prices in Toronto sit at a (average price) : (average household income) ratio of 12:1. Above 3:1 is considered unaffordable. Clearly something must be done. Some people might shout rent controls or subsidized housing, but all those will do is shorten the supply of housing further and transfer taxpayer money to landlords respectively.

What to do?

## The Solutions

With a basic understanding of the issues, both movement of and housing of people-related, one can begin to consider the options to rectify these problems. Clearly there's only two obvious options for housing development in an expanding city so both should be discussed.

### Urban Sprawl

The first option is to continue with the current method of expansion. More houses and more urban sprawl. Urban sprawl often has negative connotations, but this is obviously the easier solution in terms of policy as it would mean no change to housing policy and people could continue with their current way of life, meaning no political capital is required. This is not necessarily a wrong solution, but it puts considerably more strain on the people-moving infrastructure. In the example of the GTA if this were the method that were decided upon for the future then a reliance on cars is going to remain. This is again manageable, but so much space will be wasted on cars. The title picture of this article does a good job of exemplifying the amount of space can be wasted on car-related infrastructure. With space at a premium, as already established, this becomes a sub-optimal solution.

This in mind: the only solution in this case would to be to build an absolutely phenomenal public transit system. Unfortunately, no Canadian city's public transit system is of even adequate quality compared to their global peers. Though no one would be upset if this were to suddenly and miraculously change, one would hesitate to trust the current system to build one of the world's most ambitious public transit systems with their current record.

### Intensification

The other option is to intensify. This means that current space should be redeveloped to increase the amount of people and services within a given area. This is the preferred method for most other metropoleis world-wide to handle housing concerns, which definitely gives it the weight of experience. Where this solution has its failings is in cost and materials.

Buildings that result from intensification are usually concrete and steel heavy. Although these are not exactly rare materials, they are considerably more costly than the lumber which is available in vast quantities in Canada. Therefore, in order to lower the cost of such an intensification programme, it would make sense for governments to explore new materials and options for building construction. An example of this is Cross-Laminated Timber (CLT). This material has already been used to build medium-height buildings in Canada and other countries. CLT has the advantage that is a material made entirely from wood, a renewable resource of vast abundance in Canada with a well developed extraction industry. As well, the environment benefits from the switch. Concrete and steel require vast amounts of energy and greenhouse gas emissions to produce and transport. CLT on the other hand is a carbon trap, gathering carbon from the atmosphere during its growth as trees and storing it in our buildings. This is just one example, but the big change should be subsidizing these new construction methods rather than relying on the exiting ones. By using a relatively lightweight material like CLT, Canada can begin a move towards pre-fabricated building components as well. Sections of much larger buildings can be constructed in an assembly-line and craned into position wherever they need to be placed. This can significantly reduce the ever-dreaded long construction times, a particularly important issue in Ontario's short optimal build season. Medium-sized apartment blocks (8-12 stories to avoid the high engineering costs and sunlight-blocking that come with taller buildings) can be integrated with with commercial zoning and public transport to reduce the need for cars. By reducing the distances between residential and commercial zones to essentially zero, by mixing them together, the need for car-based transport is reduced and thus more real-estate is freed for residential and commercial zoning, creating a feedback effect of improvement.

Some might be concerned that Canadians would not want the smaller living-spaces that come with apartments and would push back against such a change. Although, definitely people will push back against any change, Canadians actually prefer a living-space in the 1000-1500sq. ft. size range rather than the current Canadian average of 1792sq. ft.

**TL;DR:** Car infrastructure takes up a lot of space and limits cities.

This solution does not only apply to the GTA, although evidently the GTA has the largest housing problems. Many other major cities use the medium-sized apartment block strategy mixed with commercial zoning even in low-density areas. This allows people in extra-urban areas to benefit from the cost-saving and quality of life improvement of less car usage and preserves the environment as a bonus. Pre-fabricated build solutions would keep the costs of these constructions down and make them more viable in these low-density areas.

## Specific Recommendations

### Short-Term
- Move towards more mixed commercial and residential zoning rules
- Minimize transfers on public transportation routes
- Make dedicated Tram/Bus lanes and integrate these vehicles with traffic light timings to reduce public transport tardiness.
- Embrace superior road designs for existing infrastructure, eg. Diverging Diamond Interchanges, round-abouts.
- Shift existing lanes in the urban core to bike paths, separated from the car lanes with a curb, and with a separate traffic light cycle.

### Long-Term
- Move government subsidies to forward-thinking, made-for-Canada construction techniques: eg. (Cross-Laminated Timber, pre-fabricated building components)
- Increase the number of vehicles on public transportation routes, diverting funding from road expansion and increase route coverage.
- Change zoning in all areas to require a high quantity of high-density development and avoid issuing build permits for low-occupancy housing.
- Avoid superfluous develompent that wastes space that could be used for housing, eg. above-ground parking lots, street-side parking in the urban core or areas that have driveways, front-yards on houses.
- Embrace pedestrian-focused cities.

## The Sources
- [The Independent](https://www.independent.co.uk/travel/news-and-advice/commuting-cities-best-worst-ranked-london-rio-de-janeiro-nice-a8406031.html)
- [2016 Canadian Census](https://en.wikipedia.org/wiki/2016_Canadian_Census)
- [Demographics of Toronto](https://en.wikipedia.org/wiki/Demographics_of_Toronto)
- [Point2Homes](https://www.point2homes.com/news/canada-real-estate/how-large-are-canadian-homes.html)`
  }
];
