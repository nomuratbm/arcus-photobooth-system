const BULBS = Array.from({ length: 18 }, (_, index) => index);

export function HolidayDecor() {
    return (
        <>
            <div className="snow" aria-hidden="true" />
            <div className="lights" aria-hidden="true">
                {BULBS.map((index) => (
                    <span key={index} className="bulb" />
                ))}
            </div>
        </>
    );
}