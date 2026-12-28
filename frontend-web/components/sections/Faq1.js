import Image from 'next/image';
import Accordion1 from "../elements/Accordion1"


export default function Faq1() {
    return (
        <>
            <section className="faq-section fix section-padding">
                <div className="right-shape">
                    <img src="/assets/img/faq/right-shape.png" alt="shape-img" />
                </div>
                <div className="faq-shape-box">
                    <div className="faq-shape">
                        <img src="/assets/img/faq/shape.png" alt="shape-img" />
                    </div>
                </div>
                <div className="container">
                    <div className="faq-wrapper">
                        <div className="row g-4">
                            <div className="col-lg-6 wow fadeInUp" data-wow-delay=".4s">
                                <div className="faq-image">
                                    {/* The same 5,582,529 B / 2110x1424 file that
                                        app/faq/page.js renders, so the box is the
                                        measured one: 633x427 at 1440, 366x247 at 390.
                                        main.css:1727 still sizes it. */}
                                    <Image
                                        src="/assets/img/faq/season1-7.png"
                                        alt="Larry Gaaga"
                                        width={2110}
                                        height={1424}
                                        sizes="(min-width: 992px) 633px, 94vw"
                                    />
                                </div>
                            </div>
                            <div className="col-lg-6">
                                <div className="faq-content">
                                    <div className="section-title">
                                        <span className="wow fadeInUp">See Our Faqs</span>
                                        <h2 className="wow fadeInUp" data-wow-delay=".3s">
                                            sssKeep Your Business Safe &amp; <br /> Ensure High Availability
                                        </h2>
                                    </div>
                                    <div className="faq-accordion mt-4 mt-md-0">
                                        <Accordion1 />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </section>
        </>
    )
}
