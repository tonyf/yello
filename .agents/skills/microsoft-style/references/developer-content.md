# Developer content

Rules for writing reference documentation, code examples, and developer text formatting, plus cloud-computing and security terminology.

## General principles

- Keep the Microsoft brand voice—warm and relaxed, crisp and clear, ready to lend a hand—even in technical content.
- Assume developers and IT pros understand fundamental programming concepts. Skip basic knowledge; focus on technology-specific or product-specific information that helps them achieve their goals.

## Reference documentation

Reference documentation describes programming elements—class libraries, object models, and language constructs. Consistency is essential: use a standard article design, predictable headings and structure, and consistent wording so developers find what they need quickly. Link to related articles.

Note: Configuration schemas, compiler options, and error messages might not follow these guidelines.

### Article titles

- Use the element name followed by an element type (Class, Method, Property, Event).
- If the name is shared by multiple elements, add a differentiator such as the parent element name or the product or technology name. Differentiators help customers find the right article in search results.

**Yes:** Clear method
**Yes:** Device.Clear method
**Yes:** Clear method (ADO)

### Elements of a reference article

Not all sections appear in all articles; sections vary by language, product, or technology.

| Section | Contains |
|---|---|
| Title and description | Element name plus one or two concise sentences. If possible, explain what the element does or represents without repeating the element name. |
| Declaration/syntax | The code signature that defines the element; optionally usage syntax. If the technology works with multiple languages, provide syntax for each. |
| Parameters | Description and data type of each parameter. If appropriate, note whether required or optional, input or output. Provide useful detail—don't just repeat the parameter name or data type. |
| Return value | Describe the value and its data type. If the value is a Boolean indicating a condition, describe the condition. |
| Remarks | Additional information and important details not obvious from syntax, parameters, or return value: fuller behavior, comparisons with similar elements, potential issues in use. |
| Example | A code example showing how to use the element. |
| Requirements or Applies to | Language or platform requirements for using the element. |
| See also | Links to more information and related elements. |
| Property value | Description of a property or field value, its data type, and its default value if any. |
| Exceptions/error codes | List exceptions or errors the element can throw or raise, and the conditions under which they occur. |
| Permissions | Security permissions that apply to the element, if required. |

Parameter description example:

**Yes:** *Source* — Optional. A **String** value that contains a URL identifying the **Record** to be moved. If *Source* is omitted or specifies an empty string, the object represented by this **Record** is moved.

- If you generate reference documentation from source code comments, review the quality and appropriateness of the comments. Developers might leave out details that are important to customers.
- Remove implementation or internal details that aren't suitable for documentation.

## Code examples

Code examples range from one-line examples interspersed with text, to short self-contained examples that illustrate specific points, to long samples showing multiple features, complex scenarios, or best practices. Developers use them to assess a technology, learn a language, and write and debug code—and many copy or adapt example code directly.

- Identify tasks and scenarios meaningful to your audience, and create examples that illustrate those scenarios. Examples that merely demonstrate product features are useful only when they address problems developers are trying to solve.

### Planning code examples

- Create concise examples that exemplify key development tasks. Start with simple examples and build up complexity after you cover common scenarios.
- Prioritize frequently used elements and elements that are difficult to understand or tricky to use.
- Don't use code examples to illustrate obvious points or contrived scenarios.
- Create examples that are easy to scan and understand. Reserve complicated examples for tutorials and walkthroughs, where you can explain step by step how the example works.
- Add an introduction describing the scenario and explaining anything not clear from the code. List requirements and dependencies for using or running the example.
- Provide an easy way for developers to copy and run the code. For interactive or animated features, consider letting developers run the example directly from the content page.
- Use appropriate keywords, linking strategies, and other SEO techniques to improve visibility, such as links between related code example pages and content pages.

### Writing code examples

- Design code for reuse. Help developers determine what to modify.
- Add comments to explain details, but don't overdo it. Don't state the obvious.
- Show expected output, either in a separate section after the example or in code comments within it.
- Consider accessibility requirements for code that creates UI. For example, include alternate text for images.
- Write secure code: always validate user input, never hard-code passwords, and use code-analysis tools to detect security issues.
- Show exception handling only when it's intrinsic to the example. Don't catch exceptions thrown when invalid arguments are passed to parameters.
- Always compile and test your code.

## Formatting developer text elements

Follow these conventions consistently so readers can locate and interpret information.

| Element | Formatting |
|---|---|
| Attributes | Bold. Capitalization varies. (**IfOutputPrecision**) |
| Classes (predefined or user-defined) | Bold. Capitalization varies. (**filebuf**, **BitArray**) |
| Code samples, keywords and variables within text, user-defined program elements within text | Monospace. (`void main ()`) |
| Command-line commands | Bold. All lowercase. (**copy**) |
| Command-line options (switches, flags) | Bold. Capitalize the way the option must be typed. (**/a**, **/Aw**) |
| Constants | Usually bold. Capitalization varies. (**INT_MAX**) |
| Control classes | Often bold. All uppercase. (**EDIT** control class) |
| Data formats | Often bold. All uppercase. (**CF_DIB** format) |
| Data structures and their members (predefined) | Bold. Capitalization varies. (**BITMAP**, **bmBits**) |
| Data types | Bold. Capitalization follows the API. (**DWORD**, **float**) |
| Database names | Bold. Capitalization varies. (**Contoso** database) |
| Directives | Bold. (**#include**, **#define**) |
| Environment variables | Often all uppercase. (INCLUDE, SESSIONNAME) |
| Error messages | Sentence-style capitalization. Enclose in quotation marks when referenced in text. |
| Event names | Bold. Treatment varies. (the **OnClick** event procedure) |
| Fields (members of a class or structure) | Bold. Treatment varies. (**biPlanes**) |
| File attributes | All lowercase. (read-only, hidden) |
| File name extensions | All lowercase. (.mdb, .doc) |
| File names (user-defined examples) | Title-style capitalization. Internal capitals OK for readability. (MyTaxesFor2016) |
| Folder and directory names (user-defined examples) | Sentence-style capitalization. Internal capitals OK for readability. (MyFiles\Accounting\Payroll\VacPay) |
| Functions (predefined) | Usually bold. Capitalization varies. (**CompactDatabase**) |
| Handles | All uppercase. (HWND) |
| Keywords (language and OS) | Bold. Capitalization follows the API. (**main**, **True**, **void**) |
| Logical operators | Bold. All uppercase. (**AND**, **XOR**) |
| Macros | Usually all uppercase. Bold if predefined; monospace if user defined. (**LOWORD**, `MASKROP`) |
| Markup language elements (tags) | Bold. Capitalization varies. (**\<img>**, **\<!DOCTYPE html>**) |
| Mathematical constants and variables | Italic. (*a2 + b2 = c2*) |
| Members | Bold. Capitalization varies. (**ulNumCharsAllowed**) |
| Methods | Bold. Capitalization varies. (**OpenForm**, **GetPrevious**) |
| New terms | Italicize the first mention if you define it immediately in text. |
| Operators | Bold. (**+**, **-**, **sizeof**) |
| Parameters | Italic. Capitalization varies. (*Hdc*) |
| Placeholders (in syntax and user input) | Italic. (/v: *version*; Enter *password*.) |
| Ports | All uppercase. (LPT1) |
| Products, services, apps, trademarks | Usually title-style capitalization; follow trademarked names. (Microsoft Word, Surface Pro) |
| Properties | Usually bold. Capitalization varies. (**AbsolutePosition**) |
| Registers | All uppercase. Treatment varies. (DS) |
| Registry settings | Subtrees (first level) all uppercase, separated by underscores, usually bold (**HKEY_LOCAL_MACHINE**). Keys (second level) follow the UI's capitalization; subkeys follow the Regedit UI. |
| Statements | Bold. Capitalization varies. (**IMPORTS**, **LIBRARY**) |
| Structures | Usually bold. Capitalization varies. (**ACCESSTIMEOUT**) |
| Switches | Bold. Usually lowercase. (**build: commands**) |
| UI text or strings | Sentence-style capitalization. (Import from file) |
| URLs | All lowercase for complete URLs. If necessary, line-break long URLs before a slash; don't hyphenate. |
| User input | Usually lowercase unless case sensitive. Bold or italic depending on the element; italicize placeholder text within input. (Enter **-p** *password*) |
| Values | All uppercase. (DIB_PAL_COLORS) |
| Variables | Treatment varies. (bEmpty, **m_nParams**, *file_name*) |
| XML schema elements | Bold. Capitalization varies. (**ElementType** element) |

## Cloud-computing terms

Use cloud-computing terminology consistently. Before you invent a term, make sure a suitable term doesn't already exist.

| Term | Ruling |
|---|---|
| cloud | Don't capitalize. Don't use *Microsoft Cloud* or *the Cloud.* Use mostly as an adjective; use sparingly as a noun (*the cloud*). Don't use interchangeably with *internet* or *web.* |
| cloud platform, cloud services | Use *cloud platform* only for a technical audience. For a general audience, refer to cloud services. |
| community cloud | Never use. Use *hybrid cloud,* *private cloud,* or *hosted private cloud* instead. |
| dynamic service capacity | Don't use. Use *elastic service capacity* instead. |
| elastic service capacity | Use for flexible allocation of computing resources as demand changes. Define on first mention for unfamiliar audiences. |
| hosted service | Use for a service, IT solution, or application hosted by a service provider and made available over the internet. |
| hosting provider, hoster | *Cloud hosting provider* and *web hosting provider* are OK to distinguish cloud service providers from web hosts. Don't use *hoster.* |
| hybrid cloud | OK for technical audiences; define on first mention. For other audiences, talk about a hybrid model. |
| infrastructure as a service (IaaS) | Technical audiences only. Spell out on first mention; then *IaaS.* Don't capitalize as *IAAS.* Don't hyphenate as a modifier. Don't compare IaaS with common utilities such as power utilities. |
| IT as a service (ITaaS) | Technical or business-decision-maker audiences only. For a general audience, name the specific service in a cloud-computing model. Spell out on first mention; then *ITaaS.* Don't capitalize as *ITAAS.* |
| measured service | Don't use to describe contractually defined and metered services. |
| Microsoft cloud platform | Technical audiences only. Always lowercase *cloud* and *platform.* After first mention, *cloud platform* is OK. Don't use *Cloud OS.* |
| Microsoft cloud services, Microsoft cloud | Use for Microsoft business and enterprise products and services delivered over the internet. Don't use for a consumer audience. Always lowercase *cloud* and *services.* |
| on-premises, off-premises | Hyphenate in all positions. *Premises* is plural—don't use *on-premise* or *off-premise.* Don't use *on-premises cloud* or *off-premises cloud.* |
| platform as a service (PaaS) | Technical audiences only. Spell out on first mention; then *PaaS.* Don't capitalize as *PAAS.* Don't hyphenate as a modifier. |
| private cloud, hosted private cloud, public cloud | Define on first mention. |
| service-oriented architecture | Hyphenate. Spell out on first mention; then *SOA* is OK. |
| software as a service (SaaS) | Spell out on first mention; then *SaaS* is OK with technology industry audiences. Don't capitalize as *SAAS.* Don't hyphenate as a modifier. |

## Security terms

| Term | Ruling |
|---|---|
| anti-malware | Hyphenated. Adjective only, for software that detects and responds to malicious software. |
| antiphishing | Adjective only, for practices or software that detect and respond to phishing scams. |
| antispyware | Adjective only, for software that detects and sometimes removes spyware. |
| antivirus | Adjective only, for software that detects and responds to malware. Use *antivirus* instead of *anti-malware* to differentiate between antispyware and other anti-malware programs. |
| black hat hacker | Consider alternatives: *computer criminal,* *unauthorized user,* *malicious hacker.* |
| bullet-proof | Don't use. |
| deceptive software | Don't use. Use *unwanted software* instead. |
| hacker, hack | Use *malicious hacker* for an unauthorized user who intends harm; use *unauthorized user* if intent isn't known or isn't malicious. Don't use *hacker* for a general audience. OK in content for developers or in positive contexts such as hackathons. Don't use *hacker* to mean an amateur programmer, or *hack* to mean improvising a solution unless the positive context is well understood. |
| insecure | Don't use to mean *not secure.* |
| lock | Don't use to mean *protect.* |
| malicious code | Don't use. Use *malware* or *malicious software* instead. |
| malicious user | Don't use. Use *malicious hacker* instead. |
| malware, malicious software | Use *malware* for unwanted software installed without adequate user consent (viruses, worms, trojans). If the audience might not know the term, define it as *malicious software* on first mention. |
| spyware | Before calling specific software spyware, be certain it has been identified as spyware. |
| trojan horse, trojan | For a technical audience, it's OK to shorten to *trojan.* |
| unwanted software | Use as a general term for spyware, adware, and similar software. |
| vulnerability | Don't use for intentional software behavior. On first mention, add a modifier: *product vulnerability* (conditions violating a security policy), *administrative vulnerability* (failure to observe administrative best practices), or *physical vulnerability* (failure to provide physical security). After first mention, the modifier is needed only occasionally. For other issues, use the most specific term; if none exists, use *security issue.* |
| white hat hacker | Consider alternatives, such as *computer security expert.* |
